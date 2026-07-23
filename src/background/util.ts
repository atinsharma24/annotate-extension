// src/background/util.ts
// Pure helpers for the background service worker, extracted so they are
// unit-testable without the Chrome runtime (Task 16).
import type { EnvConfig, PageEntry, Session } from '../shared/types'
import { classifyEnvironment } from '../shared/context'

/**
 * Publish-time pruning: PageSession creates a page entry eagerly on every
 * navigation (design §2 lazy entries is a v1 shortcut), so never-annotated
 * pages would export as empty entries. Drop pages that have zero elements,
 * drawings, and notes AND no screenshot. Surviving page_ids are NOT renumbered
 * — screenshot filenames (screenshots/page-NN.png) key off them. Pure: returns
 * a new Session sharing the surviving page objects; the input is untouched.
 */
export function prunEmptyPages(session: Session): Session {
  return {
    ...session,
    pages: session.pages.filter(
      (p) =>
        p.elements.length > 0 ||
        p.drawings.length > 0 ||
        p.notes.length > 0 ||
        p.screenshot !== null,
    ),
  }
}

/**
 * Publish-time environment backfill: pages that were never captured (they
 * export with annotations but no screenshot) still deserve an environment —
 * it's derivable from the URL alone. Pages the capture path already classified
 * keep their capture-time value (the config may have changed since). Pure:
 * returns a new Session; untouched pages are shared, backfilled ones are
 * shallow-copied.
 */
export function backfillEnvironments(session: Session, cfg: EnvConfig): Session {
  return {
    ...session,
    pages: session.pages.map((p) =>
      p.environment == null ? { ...p, environment: classifyEnvironment(p.url, cfg) } : p,
    ),
  }
}

/**
 * Filename-safe stamp derived from a session's `created_at` ISO string:
 * `2026-07-13T14:30:00.000Z` → `2026-07-13T14-30-00` (colons/dots to dashes,
 * trimmed to seconds precision).
 */
export function downloadStamp(createdAt: string): string {
  return createdAt.replace(/[:.]/g, '-').slice(0, 19)
}

/**
 * Base64-encode bytes without blowing the call stack on large inputs.
 * `String.fromCharCode.apply` (and spread) throw `RangeError` on very large
 * arrays, so accumulate the binary string in fixed 0x8000-byte chunks before a
 * single `btoa`. Service workers lack `Buffer`, so this is the portable path.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK)
    binary += String.fromCharCode.apply(null, slice as unknown as number[])
  }
  return btoa(binary)
}

/** Wrap zip bytes as a downloadable data-URL (service workers lack `URL.createObjectURL`). */
export function zipToDataUrl(zip: Uint8Array): string {
  return 'data:application/zip;base64,' + bytesToBase64(zip)
}

/** Decode a data-URL's base64 payload to raw bytes. */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/**
 * Post-capture merge (background side; the mirror of
 * PageSession.mergeCaptureFields). Two writers race during a capture: the
 * content script owns annotations, the background owns the capture fields
 * (screenshot/captured_at/viewport, elements[].stale). `capturePage` mutates the
 * page snapshot the background loaded when the capture STARTED, so blindly
 * saving that snapshot would clobber any annotation the content script's
 * debounced flush wrote to storage during the capture round-trip.
 *
 * So after capture we re-load the session (`fresh` — authoritative for
 * annotations) and copy ONLY the background-owned fields off `capturedPage` onto
 * the matching page (by page_id) in `fresh`:
 *  - screenshot / captured_at / viewport are overwritten wholesale;
 *  - per element (matched by id) we adopt the captured `stale` flag, deleting it
 *    when the captured element carries none; elements present only in `fresh`
 *    (pinned mid-capture, unseen by the capture selector check) keep their state.
 *
 * Returns the merged `fresh` session to save, or null when `fresh` is null (the
 * session was discarded mid-capture) so the caller SKIPS the save rather than
 * resurrecting a dead session. If no page in `fresh` matches
 * `capturedPage.page_id`, `fresh` is returned unchanged.
 */
export function mergeCaptureIntoSession(
  fresh: Session | null,
  capturedPage: PageEntry,
): Session | null {
  if (!fresh) return null
  const target = fresh.pages.find((p) => p.page_id === capturedPage.page_id)
  if (!target) return fresh

  target.screenshot = capturedPage.screenshot
  target.captured_at = capturedPage.captured_at
  target.viewport = capturedPage.viewport
  target.scroll = capturedPage.scroll
  target.document_size = capturedPage.document_size
  // v1.6 context fields are capture-owned like the three above.
  target.build = capturedPage.build ?? null
  target.environment = capturedPage.environment ?? null
  target.console_log = capturedPage.console_log ?? null
  if (capturedPage.collector_error === undefined) delete target.collector_error
  else target.collector_error = capturedPage.collector_error

  const capturedEls = new Map(capturedPage.elements.map((e) => [e.id, e]))
  for (const el of target.elements) {
    const ce = capturedEls.get(el.id)
    if (!ce) continue // pinned mid-capture — capture never checked it; keep as-is
    if (ce.stale === undefined) delete el.stale
    else el.stale = ce.stale
  }
  return fresh
}
