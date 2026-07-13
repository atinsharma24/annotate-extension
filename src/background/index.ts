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
import { capturePage, isRestrictedUrl, type CaptureDeps, type Viewport } from './capture'
import { buildZip } from './bundle'
import { createSession, loadSession, saveSession, discardSession } from '../shared/session'
import type { Msg, MsgResponse } from '../shared/types'
import { downloadStamp, zipToDataUrl, prunEmptyPages } from './util'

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

// --- content-script injection ------------------------------------------------

async function injectContentScript(tabId: number): Promise<void> {
  // CRXJS's loader is idempotent-safe: the content script's own double-injection
  // guard makes re-running it harmless.
  await chrome.scripting.executeScript({ target: { tabId }, files: [contentScript] })
}

// --- icon click: start / resume a session on the active tab -----------------

chrome.action.onClicked.addListener((tab) => {
  void handleIconClick(tab)
})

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

  if (!(await loadSession())) await createSession()
  await addAnnotatingTab(tabId)
  try {
    await injectContentScript(tabId)
  } catch (err) {
    // Some pages refuse injection (e.g. CSP-locked, or a race with navigation).
    console.warn('[annotate] content-script injection failed', err)
  }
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
      case 'PUBLISH':
        handlePublish()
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
    await saveSession(session)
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
    now: () => new Date().toISOString(),
  }
}

// --- PUBLISH -----------------------------------------------------------------

async function handlePublish(): Promise<void> {
  const session = await loadSession()
  if (!session || session.pages.length === 0) throw new Error('Nothing to publish')
  // Drop eagerly-created but never-annotated page entries (design §2). Do this
  // before marking `publishing` so an all-empty session throws with the session
  // left intact and 'active'.
  const pruned = prunEmptyPages(session)
  if (pruned.pages.length === 0) throw new Error('Nothing to publish')
  session.status = 'publishing'
  pruned.status = 'publishing'
  await saveSession(session)
  // Uncaptured pages still export (design §3) — annotations are data without pixels.
  const zip = buildZip(pruned, chrome.runtime.getManifest().version)
  const stamp = downloadStamp(session.created_at)
  const url = zipToDataUrl(zip)
  await chrome.downloads.download({ url, filename: `feedback-session-${stamp}.zip` })
  // Success only — a failed download throws above and leaves the session intact.
  await discardSession()
}

// --- DISCARD -----------------------------------------------------------------

async function handleDiscard(tabId: number | undefined): Promise<void> {
  await discardSession()
  if (tabId !== undefined) await removeAnnotatingTab(tabId)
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
