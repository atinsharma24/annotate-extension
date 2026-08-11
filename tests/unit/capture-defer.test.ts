// tests/unit/capture-defer.test.ts
import { describe, it, expect } from 'vitest'
import { decideAutoCapture } from '../../src/content/lib/capture-defer'

const MAX = 30_000

describe('decideAutoCapture', () => {
  it('captures immediately when no note editor is open', () => {
    expect(decideAutoCapture(false, null, 1000, MAX)).toEqual({ defer: false, since: null })
  })

  it('defers and starts a streak when an editor is open', () => {
    expect(decideAutoCapture(true, null, 1000, MAX)).toEqual({ defer: true, since: 1000 })
  })

  it('keeps the original streak start across repeated deferrals', () => {
    // The streak must anchor to when the editor OPENED, not to each tick, or the
    // safety cap would never be reached.
    const first = decideAutoCapture(true, null, 1000, MAX)
    const second = decideAutoCapture(true, first.since, 2500, MAX)
    const third = decideAutoCapture(true, second.since, 4000, MAX)
    expect(second).toEqual({ defer: true, since: 1000 })
    expect(third).toEqual({ defer: true, since: 1000 })
  })

  it('captures anyway once the streak exceeds the cap, and resets it', () => {
    // Safety valve: an abandoned-open editor must not block the page's snapshot
    // forever. Resetting `since` stops the cap re-firing on every later tick.
    expect(decideAutoCapture(true, 1000, 1000 + MAX, MAX)).toEqual({ defer: false, since: null })
    expect(decideAutoCapture(true, 1000, 1000 + MAX + 5000, MAX)).toEqual({
      defer: false,
      since: null,
    })
  })

  it('still defers one tick below the cap (boundary)', () => {
    expect(decideAutoCapture(true, 1000, 1000 + MAX - 1, MAX)).toEqual({ defer: true, since: 1000 })
  })

  it('clears a live streak as soon as the editor closes', () => {
    // Closing mid-streak must hand back since:null so the NEXT editor session
    // gets a fresh budget instead of inheriting a partly-spent one.
    expect(decideAutoCapture(false, 1000, 2000, MAX)).toEqual({ defer: false, since: null })
  })
})
