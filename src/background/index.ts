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
import { capturePage, isRestrictedUrl, type CaptureDeps, type CaptureInfo, type PageContext } from './capture'
import { planFullPageCapture } from './stitch'
import { buildZip } from './bundle'
import { createSession, loadSession, saveSession, discardSession } from '../shared/session'
import { loadConfig, loadEnvironments } from '../shared/config'
import { classifyEnvironment } from '../shared/context'
import { ApiError, fetchProjects, type ProjectSummary } from '../shared/api'
import type { ScreenshotUpload } from '../shared/export'
import type { EnvConfig, Msg, MsgResponse, SessionEnvironment } from '../shared/types'
import { BACKEND_NAME } from '../shared/brand'
import { downloadStamp, zipToDataUrl, prunEmptyPages, bytesToBase64, dataUrlToBytes, mergeCaptureIntoSession, backfillEnvironments } from './util'
import { performSubmit, guardSession, assertValidProjectId } from './submit'
import {
  OUTBOX_ALARM,
  OUTBOX_HEARTBEAT_MINUTES,
  loadOutbox,
  saveOutbox,
  clearOutbox,
  markFailure,
  isDue,
  isSameJob,
  type OutboxJob,
} from './outbox'

// Environment-domain adapter (merge Phase 2): the design track stores staging/
// production as comma/newline-separated hostname strings under 'environments'
// (shared/config.ts), while v1.6's classifyEnvironment expects an EnvConfig with
// string[] lists. Bridge the two here so the collector's env classification runs
// against the design storage — superseding the dropped options env module.
const parseList = (s: string): string[] =>
  s.split(/[,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean)

async function loadEnvConfig(): Promise<EnvConfig> {
  const e = await loadEnvironments()
  return { staging: parseList(e.staging), production: parseList(e.production) }
}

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
  if (!hadSession) await createSession(await captureEnvironment(tabId))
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
        handleCapture(msg.pageId, tabId, windowId, msg.fullPage ?? false)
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
      case 'SUBMIT':
        handleSubmit(tabId, msg.projectId)
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: submitErrorMessage(err) }))
        return true
      case 'FETCH_PROJECTS':
        handleFetchProjects()
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: submitErrorMessage(err) }))
        return true
      case 'OUTBOX_STATUS':
        outboxStatus()
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'OUTBOX_DISMISS':
        dismissOutbox()
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'OUTBOX_EXPORT_ZIP':
        exportOutboxZip()
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }))
        return true
      case 'OUTBOX_RETRY':
        handleOutboxRetry(msg.projectId)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: submitErrorMessage(err) }))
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
  fullPage = false,
): Promise<void> {
  if (tabId === undefined) throw new Error('No tab id for capture')
  if (capturesInFlight.has(tabId)) throw new Error('A capture is already in progress for this tab')
  capturesInFlight.add(tabId)
  try {
    const session = await loadSession()
    if (!session) throw new Error('No active session')
    const page = session.pages.find((p) => p.page_id === pageId)
    if (!page) throw new Error(`Page not found: ${pageId}`)

    const info = await getCaptureInfo(tabId)
    await capturePage(tabId, page, info, makeCaptureDeps(windowId), fullPage)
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

async function getCaptureInfo(tabId: number): Promise<CaptureInfo> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio,
      },
      scroll: { x: window.scrollX, y: window.scrollY },
      documentSize: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
    }),
  })
  const info = result?.result as CaptureInfo | undefined
  if (!info) throw new Error('Failed to read viewport')
  return info
}

/**
 * Best-effort client environment read at session start (v1.3). Failure never
 * blocks a session — the bundle simply carries `environment: null`.
 */
async function captureEnvironment(tabId: number): Promise<SessionEnvironment | null> {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        user_agent: navigator.userAgent,
        platform: navigator.platform,
        language: navigator.language,
        screen: { width: window.screen.width, height: window.screen.height },
        dpr: window.devicePixelRatio,
      }),
    })
    const env = result?.result as Omit<SessionEnvironment, 'extension_version' | 'captured_at'> | undefined
    if (!env) return null
    return {
      ...env,
      extension_version: chrome.runtime.getManifest().version,
      captured_at: new Date().toISOString(),
    }
  } catch {
    return null
  }
}

const MAX_STITCH_SEGMENTS = 20
// captureVisibleTab is quota-limited to ~2/sec; keep frames just above 500ms.
const CAPTURE_MIN_INTERVAL_MS = 550
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function captureVisibleTabPng(windowId: number | undefined): Promise<string> {
  // captureVisibleTab screenshots the active tab of the given window.
  return windowId === undefined
    ? chrome.tabs.captureVisibleTab({ format: 'png' })
    : chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
}

/**
 * Full-page screenshot: scroll the tab a viewport at a time and stitch the frames
 * onto one OffscreenCanvas. Best-effort — any failure (canvas unavailable, quota,
 * an executeScript race) returns a single viewport shot and it never throws.
 * position:fixed/sticky elements are hidden after the first (top) frame so they
 * render once instead of repeating down the image; the original scroll position
 * is always restored. Auto-capture stays viewport-only; this runs only for the
 * explicit "Full-page snapshot" panel action.
 */
async function captureFullPage(
  tabId: number,
  windowId: number | undefined,
  info: CaptureInfo,
): Promise<string> {
  try {
    const dpr = info.viewport.dpr || 1
    const plan = planFullPageCapture(info.documentSize.height, info.viewport.height, MAX_STITCH_SEGMENTS)
    if (
      plan.segments.length <= 1 ||
      typeof OffscreenCanvas === 'undefined' ||
      typeof createImageBitmap === 'undefined'
    ) {
      return await captureVisibleTabPng(windowId)
    }

    const canvas = new OffscreenCanvas(
      Math.round(info.viewport.width * dpr),
      Math.round(plan.canvasHeight * dpr),
    )
    const ctx = canvas.getContext('2d')
    if (!ctx) return await captureVisibleTabPng(windowId)

    const scrollTo = (y: number): Promise<unknown> =>
      chrome.scripting.executeScript({ target: { tabId }, func: (yy: number) => window.scrollTo(0, yy), args: [y] })

    const setFixedHidden = (hide: boolean): Promise<unknown> =>
      chrome.scripting.executeScript({
        target: { tabId },
        func: (h: boolean) => {
          const ID = '__annotate_fp_hide'
          document.getElementById(ID)?.remove()
          for (const el of Array.from(document.querySelectorAll('[data-annotate-fp]')))
            el.removeAttribute('data-annotate-fp')
          if (!h) return
          for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
            if (el.closest('[data-annotate-root]')) continue
            const pos = getComputedStyle(el).position
            if (pos === 'fixed' || pos === 'sticky') el.setAttribute('data-annotate-fp', '1')
          }
          const style = document.createElement('style')
          style.id = ID
          style.textContent = '[data-annotate-fp]{visibility:hidden !important;}'
          document.documentElement.appendChild(style)
        },
        args: [hide],
      })

    let lastCaptureAt = 0
    try {
      for (let i = 0; i < plan.segments.length; i++) {
        const seg = plan.segments[i]
        if (!seg) continue
        await scrollTo(seg.scrollY)
        if (i === 1) await setFixedHidden(true).catch(() => {})
        await delay(Math.max(CAPTURE_MIN_INTERVAL_MS - (Date.now() - lastCaptureAt), 120)) // settle paint + honor quota
        const url = await captureVisibleTabPng(windowId)
        lastCaptureAt = Date.now()
        const bitmap = await createImageBitmap(
          new Blob([dataUrlToBytes(url) as unknown as BlobPart], { type: 'image/png' }),
        )
        ctx.drawImage(bitmap, 0, Math.round(seg.destY * dpr))
        bitmap.close()
      }
    } finally {
      await setFixedHidden(false).catch(() => {})
      await scrollTo(info.scroll.y).catch(() => {})
    }

    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return 'data:image/png;base64,' + bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
  } catch (err) {
    console.warn('[annotate] full-page capture failed; using viewport shot', err)
    return captureVisibleTabPng(windowId)
  }
}

function makeCaptureDeps(windowId: number | undefined): CaptureDeps {
  return {
    sendToTab: async (tabId, msg) => {
      await chrome.tabs.sendMessage(tabId, msg)
    },
    captureTab: async (_tabId) => captureVisibleTabPng(windowId),
    captureFullTab: async (tabId, info) => captureFullPage(tabId, windowId, info),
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
  await finishSession(tabId)
}

/**
 * Common tail of publish/submit/queue: the session is gone, so no annotating
 * tab should re-inject. Notify every OTHER annotating tab to tear down its
 * overlay (the toolbar sender does that itself), then remove the acting tab;
 * with no tab context (popup-initiated), clear the whole set.
 */
async function finishSession(tabId: number | undefined): Promise<void> {
  await discardSession()
  await notifySessionEnded(tabId)
  if (tabId !== undefined) await removeAnnotatingTab(tabId)
  else await clearAnnotatingTabs()
}

// --- SUBMIT (Orbiter intake) ---------------------------------------------------

export interface SubmitOutcome {
  status: 'submitted' | 'queued'
  bugs?: { id: string; title: string }[]
  // True when the server holds the report in a review inbox instead of
  // creating tickets immediately.
  review?: boolean
  nextRetryAt?: number
}

/**
 * Popup-facing error text. ApiErrors are encoded `kind:message` so the popup
 * can map them to guidance; everything else is the bare message (never the
 * `Error: ` stringification, which would leak into the popup verbatim).
 */
function submitErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return `${err.kind}:${err.message}`
  if (err instanceof Error) return err.message
  return String(err)
}

/**
 * Submit the session to Orbiter (mirrors handlePublish's status/rollback
 * discipline). Retryable failures queue the pruned snapshot in the outbox —
 * the report is then out of the user's hands either way, so the live session
 * ends. Non-retryable failures roll the session back to 'active' so the user
 * can fix the config (or fall back to zip export) without losing anything.
 */
async function handleSubmit(tabId: number | undefined, projectId: string): Promise<SubmitOutcome> {
  const config = await loadConfig()
  if (!config) throw new Error(`${BACKEND_NAME} is not configured — open the extension options`)
  // The destination is picked per-send in the popup: reject a missing/malformed
  // id here (before any status flip) so the session stays 'active' and the user
  // re-picks. A local guard, never queued.
  assertValidProjectId(projectId)
  const session = await loadSession()
  if (!session || session.pages.length === 0) throw new Error('Nothing to submit')
  const pruned = prunEmptyPages(session)
  guardSession(pruned) // throws before we flip status — session stays 'active'

  // The outbox holds ONE report. A queued/dead report owns the only copy of an
  // earlier session (its live session was discarded when it queued), so we must
  // never overwrite it — that would lose it silently. Refuse the new submit
  // (this session stays active: retry it once the queued one drains, or export
  // it as a zip in the meantime). Thrown before the status flip, so nothing is
  // lost either way.
  if (await loadOutbox()) {
    throw new Error(
      `A previous report is still waiting to reach ${BACKEND_NAME} — retry, dismiss, or download it first, then submit this one.`,
    )
  }

  session.status = 'publishing'
  await saveSession(session)

  // Backfill environment for pages the capture path never classified (notes-only,
  // never-captured pages export with annotations but no screenshot). Mirrors
  // handlePublish: the environment is URL-derivable even without a capture. Both
  // the live submit and any queued retry then carry it — the outbox owns this
  // backfilled snapshot, so retryOutbox replays it unchanged.
  const ready = backfillEnvironments(pruned, await loadEnvConfig())

  const creds = { apiBaseUrl: config.apiBaseUrl, apiKey: config.apiKey }
  const uploaded: Record<string, ScreenshotUpload> = {}
  try {
    const result = await performSubmit(ready, projectId, creds, uploaded)
    await finishSession(tabId)
    return {
      status: 'submitted',
      bugs: result.bugs,
      review: result.status === 'pending',
    }
  } catch (err) {
    if (err instanceof ApiError && err.retryable) {
      const job = markFailure(
        {
          sessionSnapshot: ready,
          projectId,
          uploaded,
          attempts: 0,
          nextAt: null,
          state: 'queued',
          lastError: '',
        },
        { message: err.message, retryable: true },
        Date.now(),
      )
      await saveOutbox(job)
      // Self-driving heartbeat (survives SW eviction); the nextAt gate in
      // retryOutbox keeps the backoff exact.
      chrome.alarms.create(OUTBOX_ALARM, { periodInMinutes: OUTBOX_HEARTBEAT_MINUTES })
      await finishSession(tabId)
      return { status: 'queued', nextRetryAt: job.nextAt ?? undefined }
    }
    // Non-retryable (bad key, no access, validation): restore 'active'.
    try {
      const current = await loadSession()
      if (current) {
        current.status = 'active'
        await saveSession(current)
      }
    } catch {
      // Swallow: the submit error below is what matters.
    }
    throw err
  }
}

/**
 * List the projects this key can file into (server-side scoped to what the key's
 * owner can access). Drives the popup's per-send picker. Throws when Orbiter
 * isn't configured so the popup shows the connect path instead of an empty list.
 */
async function handleFetchProjects(): Promise<ProjectSummary[]> {
  const config = await loadConfig()
  if (!config) throw new Error(`${BACKEND_NAME} is not configured — open the extension options`)
  return fetchProjects({ apiBaseUrl: config.apiBaseUrl, apiKey: config.apiKey })
}

/**
 * Retry the queued report from where it left off (uploads are resumed). The
 * terminal writes are guarded by job identity (session id): if the user
 * dismissed or zipped the report while this retry was in flight, the slot is
 * empty or holds a different report, so we must not clear or resurrect it.
 */
// Reentrancy guard: within one service-worker instance, keep at most one retry
// in flight so an alarm firing while a reconcile-armed retry is mid-upload can't
// double-POST the same report. Across SW instances (eviction + restart) the
// server's session_id dedup is the backstop.
let retryInFlight = false

/**
 * Make a background queued→dead transition visible — the popup that queued the
 * report is long closed, so mirror the success badge with a warning mark that
 * clears itself. (No chrome.notifications: that permission isn't requested.)
 */
function badgeDeadLetter(): void {
  void chrome.action.setBadgeText({ text: '!' })
  setTimeout(() => void chrome.action.setBadgeText({ text: '' }), 8000)
}

async function retryOutbox(): Promise<void> {
  if (retryInFlight) return
  const job = await loadOutbox()
  // No queued job → no reason for the heartbeat to keep firing; clear it.
  if (!job || job.state !== 'queued') {
    await chrome.alarms.clear(OUTBOX_ALARM)
    return
  }
  // Backoff gate: a heartbeat that fires before the job is due just returns; the
  // next one re-checks. This preserves the exact backoff and the server limit.
  if (!isDue(job, Date.now())) return
  const config = await loadConfig()
  if (!config) {
    if (isSameJob(job, await loadOutbox())) {
      await saveOutbox({ ...job, state: 'dead', nextAt: null, lastError: `${BACKEND_NAME} connection removed` })
      await chrome.alarms.clear(OUTBOX_ALARM) // dead — stop the heartbeat
      badgeDeadLetter()
    }
    return
  }
  retryInFlight = true
  try {
    await performSubmit(
      job.sessionSnapshot,
      job.projectId,
      { apiBaseUrl: config.apiBaseUrl, apiKey: config.apiKey },
      job.uploaded,
    )
    if (isSameJob(job, await loadOutbox())) await clearOutbox()
    await chrome.alarms.clear(OUTBOX_ALARM) // drained — stop the heartbeat
    // Quiet success signal — the popup that queued it is long closed.
    void chrome.action.setBadgeText({ text: '✓' })
    setTimeout(() => void chrome.action.setBadgeText({ text: '' }), 5000)
  } catch (err) {
    if (!isSameJob(job, await loadOutbox())) return // dismissed/replaced mid-retry
    const retryable = err instanceof ApiError ? err.retryable : false
    const message = err instanceof Error ? err.message : String(err)
    const next: OutboxJob = markFailure(job, { message, retryable }, Date.now())
    await saveOutbox(next)
    // On queued → the heartbeat already re-fires (no one-shot needed). On dead →
    // stop the heartbeat and badge the background death so it isn't invisible.
    if (next.state === 'dead') {
      await chrome.alarms.clear(OUTBOX_ALARM)
      badgeDeadLetter()
    }
  } finally {
    retryInFlight = false
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === OUTBOX_ALARM) void retryOutbox()
})

/**
 * Ensure the periodic retry heartbeat exists iff a queued report exists, and is
 * cleared otherwise. Runs on every SW cold start (startup, install, and the
 * bare call below), so a stranded queued job — left with no alarm by a retry
 * that died mid-flight (SW eviction, crash) — is re-driven the next time
 * anything touches the extension. A periodic alarm re-schedules itself on every
 * fire and survives eviction, so no single missed create can strand a job.
 */
async function reconcileOutbox(): Promise<void> {
  const job = await loadOutbox()
  if (job && job.state === 'queued') {
    // Check-then-create: re-creating a same-named alarm cancels + reschedules its
    // first fire to +period, so an UNCONDITIONAL create on every SW cold start
    // (frequent — tab-load wakes) would keep pushing the retry out and starve it.
    // Only arm the heartbeat when one isn't already scheduled.
    if (!(await chrome.alarms.get(OUTBOX_ALARM))) {
      chrome.alarms.create(OUTBOX_ALARM, { periodInMinutes: OUTBOX_HEARTBEAT_MINUTES })
    }
  } else {
    await chrome.alarms.clear(OUTBOX_ALARM)
  }
}

chrome.runtime.onStartup.addListener(() => void reconcileOutbox())
chrome.runtime.onInstalled.addListener(() => void reconcileOutbox())
// A one-shot retry alarm is consumed when the retry starts, so a retry that
// dies mid-flight leaves the job queued with no pending alarm. onStartup only
// fires on browser launch — not on a normal SW wake — so also reconcile on
// every SW cold start (popup open, message, alarm all re-execute this module),
// which re-arms a stranded retry the next time anything touches the extension.
void reconcileOutbox()

export interface OutboxStatusData {
  present: boolean
  state?: 'queued' | 'dead'
  attempts?: number
  nextAt?: number | null
  lastError?: string
}

async function outboxStatus(): Promise<OutboxStatusData> {
  const job = await loadOutbox()
  if (!job) return { present: false }
  return {
    present: true,
    state: job.state,
    attempts: job.attempts,
    nextAt: job.nextAt,
    lastError: job.lastError,
  }
}

async function dismissOutbox(): Promise<void> {
  await clearOutbox()
  await chrome.alarms.clear(OUTBOX_ALARM)
}

/** Salvage a queued/dead report as the classic zip download, then drop it. */
async function exportOutboxZip(): Promise<void> {
  const job = await loadOutbox()
  if (!job) throw new Error('No queued report')
  const zip = buildZip(job.sessionSnapshot, chrome.runtime.getManifest().version)
  await chrome.downloads.download({
    url: zipToDataUrl(zip),
    filename: `feedback-session-${downloadStamp(job.sessionSnapshot.created_at)}.zip`,
  })
  await dismissOutbox()
}

/**
 * Recover the queued/dead report — optionally into a DIFFERENT project. When a
 * projectId is supplied (the outbox "Change project & retry" control), rewrite
 * the destination and re-queue with a fresh backoff budget so the retry fires
 * now; the outbox equivalent of an inbox reassignment. Then drive one retry
 * immediately (alarms have a ≥30s floor). An invalid id throws a local guard —
 * the report is left untouched.
 */
async function handleOutboxRetry(projectId?: string): Promise<void> {
  const job = await loadOutbox()
  if (!job) throw new Error('No queued report')
  if (projectId !== undefined) {
    assertValidProjectId(projectId)
    // Don't re-target while a retry is mid-flight: that retry holds the old
    // snapshot and its terminal write would clobber the re-target (or file to the
    // old project). Ask the user to retry once it settles.
    if (retryInFlight) throw new Error('A retry is already running — try again in a moment.')
    await saveOutbox({ ...job, projectId, state: 'queued', nextAt: null, attempts: 0, lastError: '' })
    chrome.alarms.create(OUTBOX_ALARM, { periodInMinutes: OUTBOX_HEARTBEAT_MINUTES })
  }
  await retryOutbox()
}

// --- DISCARD -----------------------------------------------------------------

async function handleDiscard(tabId: number | undefined): Promise<void> {
  // finishSession notifies every OTHER annotating tab to tear down (the
  // toolbar sender does that itself); a popup-initiated discard (no tab
  // context) clears the whole set so stale tab ids can't re-inject later.
  await finishSession(tabId)
}

// --- SESSION_STATUS ----------------------------------------------------------

interface SessionStatus {
  active: boolean
  pageCount?: number
  annotationCounts?: { elements: number; drawings: number; notes: number }
  /** Orbiter connection configured — the popup offers Submit instead of zip-first. */
  configured: boolean
  outbox: OutboxStatusData
}

async function handleSessionStatus(): Promise<SessionStatus> {
  const [session, config, outbox] = await Promise.all([
    loadSession(),
    loadConfig(),
    outboxStatus(),
  ])
  const base = { configured: config !== null, outbox }
  if (!session) return { active: false, ...base }
  const annotationCounts = session.pages.reduce(
    (acc, p) => {
      acc.elements += p.elements.length
      acc.drawings += p.drawings.length
      acc.notes += p.notes.length
      return acc
    },
    { elements: 0, drawings: 0, notes: 0 },
  )
  return { active: true, pageCount: session.pages.length, annotationCounts, ...base }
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

  // Drive an outbox retry immediately (real alarms have a ≥30s floor, useless
  // in a spec). Reuses the production retryOutbox path verbatim.
  const retryOutboxNow = async (): Promise<void> => {
    await retryOutbox()
  }

  // Invoke the real SUBMIT handler (popup-equivalent, no tab context) and
  // report its outcome/refusal. Lets a spec exercise handleSubmit's
  // refuse-to-overwrite guard directly, independent of the popup button state.
  // Threads a valid default projectId (the popup supplies one per send).
  const submitForTest = (
    projectId = 'a1b2c3d4e5f6a1b2c3d4e5f6',
  ): Promise<{ ok: boolean; error?: string }> =>
    handleSubmit(undefined, projectId).then(
      () => ({ ok: true }),
      (err) => ({ ok: false, error: submitErrorMessage(err) }),
    )

  Object.assign(globalThis as Record<string, unknown>, {
    startSessionForTab,
    installBridgeForTab,
    captureForTab,
    discardForTest,
    publishDryRun,
    retryOutboxNow,
    submitForTest,
  })
}
