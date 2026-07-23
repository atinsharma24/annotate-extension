// tests/unit/stitch.test.ts
import { describe, it, expect } from 'vitest'
import { planFullPageCapture } from '../../src/background/stitch'

const VH = 1000
const MAX = 20

describe('planFullPageCapture', () => {
  it('returns a single segment when the page fits in one viewport', () => {
    const plan = planFullPageCapture(800, VH, MAX)
    expect(plan.segments).toHaveLength(1)
    expect(plan.segments[0]).toEqual({ scrollY: 0, destY: 0 })
    expect(plan.truncated).toBe(false)
  })

  it('steps by exact viewports when the page is a whole multiple', () => {
    const plan = planFullPageCapture(3 * VH, VH, MAX)
    expect(plan.segments.map((s) => s.scrollY)).toEqual([0, 1000, 2000])
    expect(plan.canvasHeight).toBe(3000)
    expect(plan.truncated).toBe(false)
  })

  it('clamps the final frame to max scroll so it never scrolls past the bottom', () => {
    // 2.5 viewports → 3 frames; last clamps to docHeight - viewHeight = 1500.
    const plan = planFullPageCapture(2500, VH, MAX)
    expect(plan.segments.map((s) => s.scrollY)).toEqual([0, 1000, 1500])
    expect(plan.canvasHeight).toBe(2500)
    expect(plan.truncated).toBe(false)
    // destY mirrors scrollY so overlapping frames paint identical rows.
    expect(plan.segments[2]).toEqual({ scrollY: 1500, destY: 1500 })
  })

  it('truncates to the top maxSegments viewports on a pathological page', () => {
    const plan = planFullPageCapture(100 * VH, VH, MAX)
    expect(plan.segments).toHaveLength(MAX)
    expect(plan.segments[0]!.scrollY).toBe(0)
    expect(plan.segments[MAX - 1]!.scrollY).toBe((MAX - 1) * VH)
    expect(plan.canvasHeight).toBe(MAX * VH)
    expect(plan.truncated).toBe(true)
  })

  it('degrades gracefully on invalid dimensions', () => {
    const plan = planFullPageCapture(0, 0, MAX)
    expect(plan.segments).toHaveLength(1)
    expect(plan.truncated).toBe(false)
  })
})
