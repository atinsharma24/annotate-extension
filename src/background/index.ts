// src/background/index.ts
// Background service worker: injection lifecycle, capture orchestration,
// publish (zip → download), and discard. Stateless coordinator — session state
// lives in chrome.storage.local; the set of tabs currently showing the toolbar
// lives in chrome.storage.session (survives SW restarts, dies with the browser).
//
// CRXJS bundles the on-demand content script and emits its web_accessible_resources
// entry via the `?script` import; the default export is the loader filename we
// hand to chrome.scripting.executeScript.
import contentScript from '../content/index?script'
import { capturePage, isRestrictedUrl, type CaptureDeps, type PageContext, type Viewport } from './capture'
import { buildZip } from './bundle'
import { createSession, loadSession, saveSession, discardSession } from '../shared/session'
import { classifyEnvironment } from '../shared/context'
import { loadEnvConfig } from '../shared/options'
import type { Msg, MsgResponse } from '../shared/types'
import {
  downloadStamp, zipToDataUrl, prunEmptyPages, bytesToBase64,
  mergeCaptureIntoSession, backfillEnvironments,
} from './util'

// --- annotating-tabs tracking (chrome.storage.session) ----------------------

const ANNOTATING_KEY = 'annotatingTabs'

async function getAnnotatingTabs(): Promise<number[]> {
  const { [ANNOTATING_KEY]: tabs } = await chrome.storage.session.get(ANNOTATING_KEY)
  return (tabs as number[] | undefined) ?? []
}

async function addAnnotatingTab(tabId: number): Promise<void> {
  const tabs = await getAnnotatingTabs()
  if (!tabs.includes(tabId)) {
    tabs.push(tabId)
    await chrome.storage.session.set({ [ANNOTATING_KEY]: tabs })
  }
}

async function removeAnnotatingTab(tabId: number): Promise<void> {
  const tabs = await getAnnotatingTabs()
  const next = tabs.filter((t) => t !== tabId)
  if (next.length !== tabs.length) {
    await chrome.storage.session.set({ [ANNOTATING_KEY]: next })
  }
}

async function hasAnnotatingTab(tabId: number): Promise<boolean> {
  return (await getAnnotatingTabs()).includes(tabId)
}

async function clearAnnotatingTabs(): Promise<void> {
  await chrome.storage.session.remove(ANNOTATING_KEY)
}

/**
 * Tell every annotating tab (optionally excluding one) that the session ended.
 * Called after a successful publish/discard, BEFORE the annotating set is
 * cleared, so tabs whose overlay wasn't torn down locally (popup-initiated
 * publish/discard, or any non-active tab) remove their now-dead overlay instead
 * of showing a live toolbar bound to a discarded session. `exceptTabId` is the
 * tab that already tears itself down (the toolbar-initiated sender), so it keeps
 * its own "Published ✓" flash + delay instead of vanishing instantly.
 * Best-effort per tab: a tab with no content script (or gone) just rejects.
 */
async function notifySessionEnded(exceptTabId?: number): Promise<void> {
  const tabs = await getAnnotatingTabs()
  await Promise.all(
    tabs
      .filter((t) => t !== exceptTabId)
      .map((t) =>
        chrome.tabs.sendMessage(t, { kind: 'SESSION_ENDED' }).catch(() => {
          /* no content script in that tab (or tab closed) — nothing to end */
        }),
      ),
  )
}

// --- content-script injection ------------------------------------------------

async function injectContentScript(tabId: number): Promise<void> {
  // CRXJS's loader is idempotent-safe: the content script's own double-injection
  // guard makes re-running it harmless.
  await chrome.scripting.executeScript({ target: { tabId }, files: [contentScript] })
}

// --- icon click: start / resume a session on the active tab -----------------

// Retained for safety, but inert since v1.3 set action.default_popup: with a
// popup configured, chrome.action.onClicked never fires (the popup opens
// instead). The popup starts sessions via the START_SESSION message below.
chrome.action.onClicked.addListener((tab) => {
  void handleIconClick(tab)
})

/**
 * Start (or resume) annotating a tab: create a session if none exists, mark the
 * tab as annotating, and inject the content script. This is the single code path
 * shared by the icon click and the E2E `startSessionForTab` hook — injection
 * errors propagate to the caller (the icon-click wrapper swallows them).
 */
async function startAnnotatingTab(tabId: number): Promise<void> {
  const hadSession = Boolean(await loadSession())
  if (!hadSession) await createSession()
  await addAnnotatingTab(tabId)
  try {
    await injectContentScript(tabId)
  } catch (err) {
    // Injection failed (CSP-locked page, navigation race, non-scriptable URL).
    // If we just created a fresh, still-empty session for this attempt, don't
    // leave an orphan behind — discard it, untrack the tab, and flag the icon.
    const session = await loadSession()
    if (!hadSession && session && session.pages.length === 0) {
      await discardSession()
      await removeAnnotatingTab(tabId)
      await chrome.action.setBadgeText({ text: '✕', tabId })
      setTimeout(() => {
        void chrome.action.setBadgeText({ text: '', tabId })
      }, 3000)
    }
    throw err
  }
}

async function handleIconClick(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id
  if (tabId === undefined) return

  if (!tab.url || isRestrictedUrl(tab.url)) {
    await chrome.action.setBadgeText({ text: '✕', tabId })
    setTimeout(() => {
      void chrome.action.setBadgeText({ text: '', tabId })
    }, 3000)
    return
  }

  try {
    await startAnnotatingTab(tabId)
  } catch (err) {
    // Some pages refuse injection (e.g. CSP-locked, or a race with navigation).
    console.warn('[annotate] content-script injection failed', err)
  }
}

// --- START_SESSION: popup-driven start / resume on the active tab -----------

/**
 * Start (or resume) annotating the active tab of the current window. Driven by
 * the popup (which carries no sender.tab), so we resolve the tab ourselves.
 * Returns a discriminated response the popup renders directly: 'No active tab'
 * when there's nothing to inject into, 'restricted' for non-scriptable URLs
 * (browser/extension pages) so the popup can show the blocked-page copy.
 */
async function handleStartSession(): Promise<MsgResponse> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const tabId = tab?.id
  if (!tab || tabId === undefined) return { ok: false, error: 'No active tab' }
  if (!tab.url || isRestrictedUrl(tab.url)) return { ok: false, error: 'restricted' }
  await startAnnotatingTab(tabId)
  return { ok: true }
}

// --- re-injection on navigation ---------------------------------------------

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return
  void handleTabComplete(tabId, tab)
})

async function handleTabComplete(tabId: number, tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.url || isRestrictedUrl(tab.url)) return
  if (!(await loadSession())) return
  if (!(await hasAnnotatingTab(tabId))) return
  try {
    await injectContentScript(tabId)
  } catch (err) {
    console.warn('[annotate] content-script re-injection failed', err)
  }
}

// --- message router ----------------------------------------------------------

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (r: MsgResponse) => void,
  ): boolean => {
    const msg = message as Msg
    const tabId = sender.tab?.id
    const windowId = sender.tab?.windowId

    switch (msg.kind) {
      case 'CAPTURE_PAGE':
        handleCapture(msg.pageId, tabId, windowId)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'START_SESSION':
        handleStartSession()
          .then((r) => sendResponse(r))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'PUBLISH':
        handlePublish(tabId)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'DISCARD':
        handleDiscard(tabId)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'SESSION_STATUS':
        handleSessionStatus()
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      default:
        // HIDE_CHROME / SHOW_CHROME are content-script bound (sent via tabs.sendMessage)
        // and never reach here; ignore anything else.
        return false
    }
  },
)

// --- CAPTURE_PAGE ------------------------------------------------------------

// Per-tab in-flight guard: captureVisibleTab is quota-limited (~2/sec) and the
// toolbar Capture button can be double-clicked. The Set is mutated synchronously
// at handler entry (before the first await) so concurrent messages are caught.
const capturesInFlight = new Set<number>()

async function handleCapture(
  pageId: string,
  tabId: number | undefined,
  windowId: number | undefined,
): Promise<void> {
  if (tabId === undefined) throw new Error('No tab id for capture')
  if (capturesInFlight.has(tabId)) throw new Error('A capture is already in progress for this tab')
  capturesInFlight.add(tabId)
  try {
    const session = await loadSession()
    if (!session) throw new Error('No active session')
    const page = session.pages.find((p) => p.page_id === pageId)
    if (!page) throw new Error(`Page not found: ${pageId}`)

    const viewport = await getViewport(tabId)
    await capturePage(tabId, page, viewport, makeCaptureDeps(windowId))
    // capturePage stamped the capture fields onto `page` (a member of the
    // snapshot loaded above). The user may have added annotations during the
    // round-trip that the content script flushed to storage; re-load the fresh
    // (annotation-authoritative) session and merge only the capture fields back
    // in, so saving here can't clobber those annotations. A null fresh load
    // means the session was discarded mid-capture — skip the save.
    const fresh = mergeCaptureIntoSession(await loadSession(), page)
    if (fresh) await saveSession(fresh)
  } finally {
    capturesInFlight.delete(tabId)
  }
}

async function getViewport(tabId: number): Promise<Viewport> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
    }),
  })
  const vp = result?.result as Viewport | undefined
  if (!vp) throw new Error('Failed to read viewport')
  return vp
}

function makeCaptureDeps(windowId: number | undefined): CaptureDeps {
  return {
    sendToTab: async (tabId, msg) => {
      await chrome.tabs.sendMessage(tabId, msg)
    },
    captureTab: async (_tabId) => {
      // captureVisibleTab screenshots the active tab of the given window.
      return windowId === undefined
        ? chrome.tabs.captureVisibleTab({ format: 'png' })
        : chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
    },
    checkSelectors: async (tabId, selectors) => {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (pairs: { id: string; selector: string }[]) =>
          Object.fromEntries(
            pairs.map(({ id, selector }) => {
              try {
                return [id, !!document.querySelector(selector)]
              } catch {
                return [id, false]
              }
            }),
          ),
        args: [selectors],
      })
      return (result?.result as Record<string, boolean>) ?? {}
    },
    getPageContext: async (tabId) => {
      // MAIN world: window.__BUILD_SHA__ and the collector's snapshot live in
      // the page's own world (the collector is a MAIN-world content script).
      // Any failure — CSP-locked frame, navigation race, no collector — must
      // degrade to nulls + collector_error, never fail the capture.
      try {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: () => {
            const meta = document.querySelector('meta[name="build-sha"]')
            const metaSha = meta?.getAttribute('content')?.trim() ?? ''
            const win = window as unknown as {
              __BUILD_SHA__?: unknown
              __annotateCollector?: { snapshot?: () => unknown }
            }
            const winSha = typeof win.__BUILD_SHA__ === 'string' ? win.__BUILD_SHA__.trim() : ''
            const build = metaSha
              ? { sha: metaSha, source: 'meta' as const }
              : winSha
                ? { sha: winSha, source: 'window' as const }
                : { sha: null, source: null }
            const collector = win.__annotateCollector
            let console_log: unknown = null
            let collector_error: string | undefined
            if (collector && typeof collector.snapshot === 'function') {
              try {
                console_log = collector.snapshot()
              } catch (err) {
                collector_error = 'collector snapshot failed: ' + String(err)
              }
            } else {
              collector_error = 'collector not present on this page'
            }
            return { build, console_log, collector_error }
          },
        })
        const ctx = result?.result as PageContext | undefined
        if (!ctx) throw new Error('page context script returned no result')
        return ctx
      } catch (err) {
        return {
          build: { sha: null, source: null },
          console_log: null,
          collector_error: String(err),
        }
      }
    },
    getEnvironment: async (url) => classifyEnvironment(url, await loadEnvConfig()),
    now: () => new Date().toISOString(),
  }
}

// --- PUBLISH -----------------------------------------------------------------

async function handlePublish(tabId: number | undefined): Promise<void> {
  const session = await loadSession()
  if (!session || session.pages.length === 0) throw new Error('Nothing to publish')
  // Drop eagerly-created but never-annotated page entries (design §2). Do this
  // before marking `publishing` so an all-empty session throws with the session
  // left intact and 'active'.
  const pruned = prunEmptyPages(session)
  if (pruned.pages.length === 0) throw new Error('Nothing to publish')
  session.status = 'publishing'
  await saveSession(session)
  try {
    // Uncaptured pages still export (design §3) — annotations are data without pixels.
    // Backfill environment for pages the capture path never classified.
    const ready = backfillEnvironments(pruned, await loadEnvConfig())
    const zip = buildZip(ready, chrome.runtime.getManifest().version)
    const stamp = downloadStamp(session.created_at)
    const url = zipToDataUrl(zip)
    await chrome.downloads.download({ url, filename: `feedback-session-${stamp}.zip` })
  } catch (err) {
    // Publish failed after we flipped storage to 'publishing' — roll it back to
    // 'active' so the session never sticks in a terminal-looking state. Best
    // effort: re-load (annotations may have moved on) and surface the original
    // publish error regardless of the rollback outcome.
    try {
      const current = await loadSession()
      if (current) {
        current.status = 'active'
        await saveSession(current)
      }
    } catch {
      // Swallow: the publish error below is what matters.
    }
    throw err
  }
  // Success: the session is gone, so no annotating tab should re-inject. Notify
  // every OTHER annotating tab to tear down its overlay (the toolbar sender does
  // that itself), then remove the publishing tab; if publish was triggered
  // without a tab context (popup), clear the whole set.
  await discardSession()
  await notifySessionEnded(tabId)
  if (tabId !== undefined) await removeAnnotatingTab(tabId)
  else await clearAnnotatingTabs()
}

// --- DISCARD -----------------------------------------------------------------

async function handleDiscard(tabId: number | undefined): Promise<void> {
  await discardSession()
  // Notify every OTHER annotating tab to tear down (the toolbar sender does that
  // itself). Then drop the discarding tab; a popup-initiated discard (no tab
  // context) clears the whole set so stale tab ids can't re-inject a later
  // session.
  await notifySessionEnded(tabId)
  if (tabId !== undefined) await removeAnnotatingTab(tabId)
  else await clearAnnotatingTabs()
}

// --- SESSION_STATUS ----------------------------------------------------------

interface SessionStatus {
  active: boolean
  pageCount?: number
  annotationCounts?: { elements: number; drawings: number; notes: number }
}

async function handleSessionStatus(): Promise<SessionStatus> {
  const session = await loadSession()
  if (!session) return { active: false }
  const annotationCounts = session.pages.reduce(
    (acc, p) => {
      acc.elements += p.elements.length
      acc.drawings += p.drawings.length
      acc.notes += p.notes.length
      return acc
    },
    { elements: 0, drawings: 0, notes: 0 },
  )
  return { active: true, pageCount: session.pages.length, annotationCounts }
}

// --- E2E test hooks ----------------------------------------------------------
// Exposed on the service-worker global ONLY under `npm run build:e2e`. In
// production `__E2E__` inlines to `false`, so this whole block (and the globals
// it assigns) is dead-code-eliminated. Each hook reuses a production code path:
// startSessionForTab → the icon-click injection path; captureForTab → the
// CAPTURE_PAGE handler; publishDryRun → the PUBLISH zip-build path minus the
// download + discard.
if (__E2E__) {
  // MAIN-world shim (window.__annotateTestApi): promise-returning methods that
  // round-trip over CustomEvents to the isolated-world content-script handler.
  // Injected via chrome.scripting with world:'MAIN', which bypasses the page CSP
  // that blocks inline <script> bridges.
  const mainWorldBridge = (): void => {
    let seq = 0
    const call = (method: string, args: unknown[]): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const id = ++seq
        const onRet = (ev: Event): void => {
          const d = (ev as CustomEvent).detail as { id: number; ok: boolean; value: unknown }
          if (!d || d.id !== id) return
          window.removeEventListener('__annotate_test_ret', onRet)
          if (d.ok) resolve(d.value)
          else reject(new Error(String(d.value)))
        }
        window.addEventListener('__annotate_test_ret', onRet)
        window.dispatchEvent(new CustomEvent('__annotate_test_call', { detail: { id, method, args } }))
      })
    ;(window as unknown as { __annotateTestApi: unknown }).__annotateTestApi = {
      pinBySelector: (sel: string) => call('pinBySelector', [sel]),
      addFloatingNote: (vx: number, vy: number, text: string, priority?: 1 | 2 | 3) =>
        call('addFloatingNote', [vx, vy, text, priority]),
      undo: () => call('undo', []),
      addElementNote: (pinId: string, text: string) => call('addElementNote', [pinId, text]),
      drawRect: (x1: number, y1: number, x2: number, y2: number) =>
        call('drawRect', [x1, y1, x2, y2]),
      getToolbarVisible: () => call('getToolbarVisible', []),
      pinBadgeCount: () => call('pinBadgeCount', []),
      currentPageNum: () => call('currentPageNum', []),
      currentUrl: () => call('currentUrl', []),
      flush: () => call('flush', []),
    }
  }

  const startSessionForTab = async (tabId: number): Promise<void> => {
    await startAnnotatingTab(tabId)
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: mainWorldBridge,
    })
  }

  // Re-inject ONLY the MAIN-world bridge (window.__annotateTestApi) without
  // touching the session. A real navigation (page.goto) tears down the MAIN
  // world, so the bridge injected by startSessionForTab is gone even though the
  // background's tabs.onUpdated listener has already re-injected the isolated-
  // world content script. The E2E spec calls this after polling for the overlay
  // to reappear on the new page. Production never uses it (dead-code-eliminated).
  const installBridgeForTab = async (tabId: number): Promise<void> => {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: mainWorldBridge,
    })
  }

  const captureForTab = async (tabId: number): Promise<void> => {
    const session = await loadSession()
    if (!session) throw new Error('No active session')
    // Current page = the last entry of the stored session (design §2).
    const page = session.pages[session.pages.length - 1]
    if (!page) throw new Error('No page to capture')
    const tab = await chrome.tabs.get(tabId)
    await handleCapture(page.page_id, tabId, tab.windowId)
  }

  // Discard the active session via the popup-equivalent path (no tab context):
  // this exercises the SESSION_ENDED broadcast + annotating-set clear, so the
  // reopen E2E can assert the overlay tears down from a background-initiated
  // discard (not a local toolbar teardown) and then re-mounts on reopen.
  const discardForTest = async (): Promise<void> => {
    await handleDiscard(undefined)
  }

  const publishDryRun = async (): Promise<string> => {
    const session = await loadSession()
    if (!session) throw new Error('No active session')
    const pruned = prunEmptyPages(session)
    if (pruned.pages.length === 0) throw new Error('Nothing to publish')
    // Build the exact bundle PUBLISH would download, but return it as base64
    // instead of writing it to disk or discarding the session.
    const ready = backfillEnvironments(pruned, await loadEnvConfig())
    return bytesToBase64(buildZip(ready, chrome.runtime.getManifest().version))
  }

  Object.assign(globalThis as Record<string, unknown>, {
    startSessionForTab,
    installBridgeForTab,
    captureForTab,
    discardForTest,
    publishDryRun,
  })
}
