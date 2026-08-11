// src/background/capture.ts
// Pure capture-orchestration logic for the background service worker.
// Chrome APIs are injected via CaptureDeps so this module is unit-testable
// (design doc §3 capture flow, §5 restricted pages).
import type { BuildInfo, Environment, LogEntry, PageEntry } from '../shared/types'

/** Viewport metadata stamped onto a page entry at capture time. */
export interface Viewport {
  width: number
  height: number
  dpr: number
}

/** Build identity + collector snapshot read from the page's MAIN world at
 *  capture time (v1.6). `console_log: null` + `collector_error` means the
 *  collector wasn't reachable — nulls, never a failed capture. */
export interface PageContext {
  build: BuildInfo
  console_log: LogEntry[] | null
  collector_error?: string
}

/**
 * Everything read from the tab at capture time. Scroll + document size (v1.3)
 * let a consumer map document-space annotation coords onto the viewport-only
 * PNG: `viewport_px = (doc_px - scroll) * dpr`.
 */
export interface CaptureInfo {
  viewport: Viewport
  scroll: { x: number; y: number }
  documentSize: { width: number; height: number }
}

/**
 * Dependencies for `capturePage`. The background wiring (src/background/index.ts)
 * implements these with real Chrome APIs:
 * - sendToTab   → chrome.tabs.sendMessage
 * - captureTab  → chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
 * - checkSelectors → chrome.scripting.executeScript mapping selector → boolean
 * - getPageContext → chrome.scripting.executeScript (world: MAIN) reading the
 *                    build-sha meta tag / window.__BUILD_SHA__ + collector snapshot
 * - getEnvironment → classifyEnvironment(url, await loadEnvConfig())
 * - now         → () => new Date().toISOString()
 */
export interface CaptureDeps {
  sendToTab: (tabId: number, msg: { kind: 'HIDE_CHROME' | 'SHOW_CHROME' }) => Promise<void>
  captureTab: (tabId: number) => Promise<string>
  /** Optional full-page (scroll-and-stitch) capture. Falls back to `captureTab`
   *  when absent or when the page already fits within one viewport. */
  captureFullTab?: (tabId: number, info: CaptureInfo) => Promise<string>
  checkSelectors: (
    tabId: number,
    selectors: { id: string; selector: string }[],
  ) => Promise<Record<string, boolean>>
  getPageContext: (tabId: number) => Promise<PageContext>
  getEnvironment: (url: string) => Promise<Environment>
  now: () => string
}

/**
 * True for pages the extension cannot annotate. Allowlist model (design §5):
 * a page is restricted UNLESS it is served over http/https — this rejects
 * file://, chrome://, chrome-extension://, about:, devtools:, data:, and any
 * other non-web scheme (which would otherwise spawn orphan sessions). The
 * Chrome Web Store is additionally excluded even though it is https, because
 * extensions cannot script it.
 */
export function isRestrictedUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.hostname === 'chromewebstore.google.com') return true
    return u.protocol !== 'http:' && u.protocol !== 'https:'
  } catch {
    // Unparseable URL → treat as restricted rather than risk an orphan session.
    return true
  }
}

/**
 * Capture flow: hide the overlay chrome, screenshot the tab, restore the
 * overlay (always — even if the screenshot throws), then re-verify element
 * selectors and stamp screenshot / captured_at / viewport onto the page entry.
 */
export async function capturePage(
  tabId: number,
  page: PageEntry,
  info: CaptureInfo,
  deps: CaptureDeps,
  fullPage = false,
): Promise<void> {
  let screenshot: string
  // HIDE_CHROME MUST stay INSIDE the try: sent from outside it, a rejected hide
  // (content listener throws before sendResponse, port closes) would throw before
  // the try was entered, so the finally never ran and SHOW_CHROME was never sent —
  // leaving the toolbar and note editor invisible indefinitely, since the
  // auto-snapshot caller swallows the error.
  try {
    await deps.sendToTab(tabId, { kind: 'HIDE_CHROME' })
    // Full-page only when asked, supported, and the page actually overflows the
    // viewport — otherwise a plain viewport shot (also the stitch fallback).
    const stitch =
      fullPage && !!deps.captureFullTab && info.documentSize.height > info.viewport.height
    screenshot = stitch ? await deps.captureFullTab!(tabId, info) : await deps.captureTab(tabId)
  } finally {
    // Swallow: if the tab died mid-capture this send fails too, and letting it
    // throw from a finally would replace the real failure with a useless one.
    try {
      await deps.sendToTab(tabId, { kind: 'SHOW_CHROME' })
    } catch {
      // Tab gone / no listener — nothing left to restore.
    }
  }

  const resolves = await deps.checkSelectors(
    tabId,
    page.elements.map((el) => ({ id: el.id, selector: el.selector })),
  )
  for (const el of page.elements) {
    if (resolves[el.id] === false) el.stale = true
    else delete el.stale
  }

  // v1.6 context: build identity + collector snapshot + environment. Both deps
  // are defensively caught here too — context is additive metadata and must
  // never fail a capture that already has its screenshot (nulls, not crashes).
  let ctx: PageContext
  try {
    ctx = await deps.getPageContext(tabId)
  } catch (err) {
    ctx = { build: { sha: null, source: null }, console_log: null, collector_error: String(err) }
  }
  let environment: Environment
  try {
    environment = await deps.getEnvironment(page.url)
  } catch {
    environment = 'unknown'
  }

  page.screenshot = screenshot
  page.captured_at = deps.now()
  page.viewport = info.viewport
  page.scroll = info.scroll
  page.document_size = info.documentSize
  page.build = ctx.build
  page.console_log = ctx.console_log
  if (ctx.collector_error === undefined) delete page.collector_error
  else page.collector_error = ctx.collector_error
  page.environment = environment
}
