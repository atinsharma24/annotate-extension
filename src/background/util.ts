// src/background/util.ts
// Pure helpers for the background service worker, extracted so they are
// unit-testable without the Chrome runtime (Task 16).
import type { Session } from '../shared/types'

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
