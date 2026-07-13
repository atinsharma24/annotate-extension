// tests/integration/page-session.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { __resetChromeStore } from '../setup'
import { PageSession } from '../../src/content/page-session'
import { createSession, loadSession, saveSession, discardSession } from '../../src/shared/session'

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

  it('flush preserves background-written capture fields', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.flush()
    // simulate background CAPTURE_PAGE write
    const stored = (await loadSession())!
    stored.pages[0]!.screenshot = 'data:image/png;base64,xxx'
    stored.pages[0]!.captured_at = '2026-07-13T15:00:00Z'
    stored.pages[0]!.viewport = { width: 100, height: 100, dpr: 1 }
    await saveSession(stored)
    // content mutates and flushes again — must NOT clobber
    ps.addNote({ id: 'N2', attached_to: null, anchor: { x: 3, y: 4 }, text: 'more' })
    await ps.flush()
    const after = (await loadSession())!
    expect(after.pages[0]!.screenshot).toBe('data:image/png;base64,xxx')
    expect(after.pages[0]!.captured_at).toBe('2026-07-13T15:00:00Z')
    expect(after.pages[0]!.notes).toHaveLength(2)
  })

  it('removeNote deletes a note by id and persists the removal', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    ps.addNote({ id: 'N2', attached_to: null, anchor: { x: 3, y: 4 }, text: 'bye' })
    ps.removeNote('N1')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.notes.map((n) => n.id)).toEqual(['N2'])
  })

  it('removeFromPage deletes an item from a non-current page and persists', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    ps.addNote({ id: 'N2', attached_to: null, anchor: { x: 3, y: 4 }, text: 'bye' })
    await ps.onUrlChange('https://a.com/y', 'Y') // page-02 becomes current
    expect(ps.page.page_id).toBe('page-02')
    ps.removeFromPage('page-01', 'notes', 'N1')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.notes.map((n) => n.id)).toEqual(['N2'])
  })

  it('removeFromPage also works for the current page across all kinds', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addDrawing({ id: 'D1', type: 'rect', color: '#f00', points: [[0, 0], [1, 1]] })
    ps.removeFromPage('page-01', 'drawings', 'D1')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.drawings).toHaveLength(0)
  })

  it('editNoteInPage updates a note text and persists', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    ps.editNoteInPage('page-01', 'N1', 'edited text')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.notes[0]!.text).toBe('edited text')
  })

  it('updateDrawing replaces the points of a drawing in the current page', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addDrawing({ id: 'D1', type: 'rect', color: '#f00', points: [[0, 0], [10, 10]] })
    ps.updateDrawing({ id: 'D1', type: 'rect', color: '#f00', points: [[5, 5], [15, 15]] })
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.drawings[0]!.points).toEqual([[5, 5], [15, 15]])
  })

  it('flush does not resurrect a discarded session', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await discardSession()
    await ps.flush()
    expect(await loadSession()).toBeNull()
  })
})
