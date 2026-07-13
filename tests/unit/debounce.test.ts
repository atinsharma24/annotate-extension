// tests/unit/debounce.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDebouncer } from '../../src/content/lib/debounce'

describe('createDebouncer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fires once after the quiet period', () => {
    const fn = vi.fn()
    const d = createDebouncer(fn, 1500)
    d.schedule()
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1499)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('coalesces a burst into a single trailing call (reschedules on each call)', () => {
    const fn = vi.fn()
    const d = createDebouncer(fn, 1000)
    d.schedule()
    vi.advanceTimersByTime(600)
    d.schedule() // resets the quiet period
    vi.advanceTimersByTime(600)
    d.schedule() // resets again
    vi.advanceTimersByTime(999)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('cancel() drops a pending call', () => {
    const fn = vi.fn()
    const d = createDebouncer(fn, 1000)
    d.schedule()
    d.cancel()
    vi.advanceTimersByTime(5000)
    expect(fn).not.toHaveBeenCalled()
  })

  it('can be rescheduled after firing', () => {
    const fn = vi.fn()
    const d = createDebouncer(fn, 1000)
    d.schedule()
    vi.advanceTimersByTime(1000)
    expect(fn).toHaveBeenCalledTimes(1)
    d.schedule()
    vi.advanceTimersByTime(1000)
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('cancel() with nothing pending is a no-op', () => {
    const fn = vi.fn()
    const d = createDebouncer(fn, 1000)
    expect(() => d.cancel()).not.toThrow()
    vi.advanceTimersByTime(2000)
    expect(fn).not.toHaveBeenCalled()
  })
})
