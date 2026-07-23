// tests/unit/theme.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { watchDocumentTheme } from '../../src/shared/theme'

type ChangeListener = (e?: Event) => void

// A controllable matchMedia stub: capture 'change' listeners so a test can drive
// an OS light/dark flip and assert the document re-resolves.
function stubMatchMedia(dark: boolean): {
  fire: (nextDark: boolean) => void
  listenerCount: () => number
} {
  const listeners = new Set<ChangeListener>()
  const mql = {
    matches: dark,
    media: '(prefers-color-scheme: dark)',
    addEventListener: (_type: 'change', cb: ChangeListener): void => {
      listeners.add(cb)
    },
    removeEventListener: (_type: 'change', cb: ChangeListener): void => {
      listeners.delete(cb)
    },
  }
  vi.stubGlobal('matchMedia', () => mql as unknown as MediaQueryList)
  return {
    fire: (nextDark: boolean): void => {
      mql.matches = nextDark
      for (const l of listeners) l()
    },
    listenerCount: () => listeners.size,
  }
}

describe('watchDocumentTheme', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete document.documentElement.dataset['theme']
  })

  it('applies a fixed light/dark preference without binding a listener', () => {
    const mm = stubMatchMedia(true)
    const unwatch = watchDocumentTheme('light')
    expect(document.documentElement.dataset['theme']).toBe('light')
    expect(mm.listenerCount()).toBe(0)
    unwatch()
  })

  it('resolves a system preference from matchMedia and live-updates on OS change', () => {
    const mm = stubMatchMedia(true)
    const unwatch = watchDocumentTheme('system')
    expect(document.documentElement.dataset['theme']).toBe('dark')
    expect(mm.listenerCount()).toBe(1)

    mm.fire(false)
    expect(document.documentElement.dataset['theme']).toBe('light')

    unwatch()
    expect(mm.listenerCount()).toBe(0)
  })
})
