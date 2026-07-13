// tests/integration/page-session.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { __resetChromeStore } from '../setup'
import { PageSession } from '../../src/content/page-session'
import { createSession, loadSession } from '../../src/shared/session'

describe('PageSession', () => {
  beforeEach(() => { __resetChromeStore(); vi.useFakeTimers() })

  it('creates a page entry for the current url and persists annotations debounced', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await vi.advanceTimersByTimeAsync(600)
    const s = await loadSession()
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('onUrlChange flushes and starts a new page entry', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.onUrlChange('https://a.com/y', 'Y')
    const s = await loadSession()
    expect(s!.pages.map((p) => p.page_id)).toEqual(['page-01', 'page-02'])
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('rehydrates annotations when re-initialized on the same page', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.flush()
    const ps2 = await PageSession.init('https://a.com/x', 'X')  // simulates reload
    expect(ps2.page.notes).toHaveLength(1)
  })
})
