// src/background/capture.ts
// Pure capture-orchestration logic for the background service worker.
// Chrome APIs are injected via CaptureDeps so this module is unit-testable
// (design doc §3 capture flow, §5 restricted pages).
import type { PageEntry } from '../shared/types'

/** Viewport metadata stamped onto a page entry at capture time. */
export interface Viewport {
  width: number
  height: number
  dpr: number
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
 * - now         → () => new Date().toISOString()
 */
export interface CaptureDeps {
  sendToTab: (tabId: number, msg: { kind: 'HIDE_CHROME' | 'SHOW_CHROME' }) => Promise<void>
  captureTab: (tabId: number) => Promise<string>
  checkSelectors: (
    tabId: number,
    selectors: { id: string; selector: string }[],
  ) => Promise<Record<string, boolean>>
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
): Promise<void> {
  await deps.sendToTab(tabId, { kind: 'HIDE_CHROME' })
  let screenshot: string
  try {
    screenshot = await deps.captureTab(tabId)
  } finally {
    await deps.sendToTab(tabId, { kind: 'SHOW_CHROME' })
  }

  const resolves = await deps.checkSelectors(
    tabId,
    page.elements.map((el) => ({ id: el.id, selector: el.selector })),
  )
  for (const el of page.elements) {
    if (resolves[el.id] === false) el.stale = true
    else delete el.stale
  }

  page.screenshot = screenshot
  page.captured_at = deps.now()
  page.viewport = info.viewport
  page.scroll = info.scroll
  page.document_size = info.documentSize
}
