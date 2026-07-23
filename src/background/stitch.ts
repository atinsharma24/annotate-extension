// src/background/stitch.ts
// Pure geometry for full-page (scroll-and-stitch) screenshots. The background
// orchestration scrolls the page to each segment's `scrollY`, captures a
// viewport-sized PNG, and draws it onto the stitched canvas at `destY`. All
// values are CSS px (multiply by dpr for the device-px canvas). No Chrome/DOM
// APIs here so the geometry is fully unit-testable.

export interface StitchSegment {
  /** CSS-px vertical scroll offset the page must be at before this frame. */
  scrollY: number
  /** CSS-px row on the stitched canvas where this frame's top is drawn. */
  destY: number
}

export interface StitchPlan {
  segments: StitchSegment[]
  /** Stitched canvas height in CSS px (× dpr for device px). */
  canvasHeight: number
  /** True when the document needs more than `maxSegments` viewports; the plan
   *  then captures only the top `maxSegments` viewports rather than scrolling a
   *  pathological page for minutes. */
  truncated: boolean
}

/**
 * Plan a vertical scroll-and-stitch capture.
 *
 * Frames step down by one viewport. The final untruncated frame is clamped to
 * the page's maximum scroll (`docHeight - viewHeight`) so it never scrolls past
 * the bottom; it simply overlaps the previous frame with identical content, so
 * drawing frames top-to-bottom yields a seamless image. A page that fits in one
 * viewport returns a single segment (callers should just take a plain viewport
 * shot). When more than `maxSegments` frames would be needed, the top
 * `maxSegments` viewports are captured and `truncated` is set.
 */
export function planFullPageCapture(
  docHeight: number,
  viewHeight: number,
  maxSegments: number,
): StitchPlan {
  if (!(viewHeight > 0) || !(docHeight > 0) || maxSegments < 1) {
    return { segments: [{ scrollY: 0, destY: 0 }], canvasHeight: Math.max(viewHeight, 0), truncated: false }
  }

  const need = Math.ceil(docHeight / viewHeight)
  const truncated = need > maxSegments
  const n = Math.min(need, maxSegments)
  const maxScroll = Math.max(0, docHeight - viewHeight)

  const segments: StitchSegment[] = []
  for (let i = 0; i < n; i++) {
    // Untruncated last frame clamps to maxScroll (overlaps the prior frame with
    // identical content); truncated frames never reach the bottom, so no clamp.
    const scrollY = truncated ? i * viewHeight : Math.min(i * viewHeight, maxScroll)
    segments.push({ scrollY, destY: scrollY })
  }

  const canvasHeight = truncated ? n * viewHeight : docHeight
  return { segments, canvasHeight, truncated }
}
