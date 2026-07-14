// Position-aware placement for element-attached notes and the attached-note
// editor. Notes/editors used to be hardcoded to the RIGHT of the pinned
// element's bbox; when the element hugged the right page edge the box landed
// off-screen. placeBeside picks the first side that keeps the box fully inside
// the page, in document coordinates: RIGHT → LEFT → BELOW → ABOVE, falling back
// to a clamped BELOW when nothing fits (e.g. a box wider than the page).
import type { BBox } from '../../shared/types'

export interface Size {
  w: number
  h: number
}

export interface Page {
  width: number
  height: number
}

/**
 * Document-space top-left for a `box` placed beside `bbox`, chosen so the box
 * stays inside `[0, page.width] × [0, page.height]`.
 *
 * Candidate order: RIGHT, LEFT, BELOW, ABOVE. The first candidate that fits
 * fully inside the page wins. If none fit, fall back to BELOW with x/y clamped
 * into the page (tall documents mean BELOW almost always fits, so the clamp is
 * only reached for pathological cases like a box wider than the whole page).
 */
export function placeBeside(
  bbox: BBox,
  box: Size,
  page: Page,
  gap = 8,
): { x: number; y: number } {
  const candidates: { x: number; y: number }[] = [
    { x: bbox.x + bbox.w + gap, y: bbox.y }, // RIGHT
    { x: bbox.x - box.w - gap, y: bbox.y }, // LEFT
    { x: bbox.x, y: bbox.y + bbox.h + gap }, // BELOW
    { x: bbox.x, y: bbox.y - box.h - gap }, // ABOVE
  ]

  for (const c of candidates) {
    const fitsX = c.x >= 0 && c.x + box.w <= page.width
    const fitsY = c.y >= 0 && c.y + box.h <= page.height
    if (fitsX && fitsY) return c
  }

  // Nothing fit: BELOW, clamped so the box stays within the page bounds.
  const belowY = bbox.y + bbox.h + gap
  return {
    x: Math.max(0, Math.min(bbox.x, page.width - box.w)),
    y: Math.max(0, Math.min(belowY, page.height - box.h)),
  }
}
