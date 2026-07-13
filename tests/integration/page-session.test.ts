// tests/integration/page-session.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { __resetChromeStore } from '../setup'
import { PageSession } from '../../src/content/page-session'
import { createSession, loadSession, saveSession, discardSession } from '../../src/shared/session'

// Minimal tab-scoped sessionStorage stub. Each PageSession reads
// globalThis.sessionStorage at init; giving distinct stubs to two instances
// simulates two independent browser tabs sharing one chrome.storage session.
function makeVisitStorage(): Storage {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() { return m.size },
  } as Storage
}

function useVisitStorage(s: Storage): void {
  Object.defineProperty(globalThis, 'sessionStorage', { value: s, configurable: true, writable: true })
}

describe('PageSession', () => {
  beforeEach(() => {
    __resetChromeStore()
    useVisitStorage(makeVisitStorage()) // fresh per-tab visit binding each test
    vi.useFakeTimers()
  })

  it('creates a page entry for the current url and persists annotations debounced', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await vi.advanceTimersByTimeAsync(600)
    const s = await loadSession()
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('mints an opaque, non-page-NN id for a new entry', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    expect(ps.page.page_id).toMatch(/^p[0-9a-z]+-[0-9a-z]{4}$/)
    expect(ps.page.page_id).not.toMatch(/^page-\d+$/)
  })

  it('onUrlChange flushes and starts a new distinct page entry', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    const firstId = ps.page.page_id
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.onUrlChange('https://a.com/y', 'Y')
    const s = await loadSession()
    expect(s!.pages).toHaveLength(2)
    expect(s!.pages[0]!.page_id).toBe(firstId)
    expect(ps.page.page_id).not.toBe(firstId) // current is the new entry
    expect(s!.pages[1]!.page_id).toBe(ps.page.page_id)
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('rebinds to the SAME entry when re-initialized on the same page (reload)', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.flush()
    // Same tab (same sessionStorage binding) → reload rebinds, no new entry.
    const ps2 = await PageSession.init('https://a.com/x', 'X')
    expect(ps2.page.page_id).toBe(ps.page.page_id)
    expect(ps2.page.notes).toHaveLength(1)
    expect((await loadSession())!.pages).toHaveLength(1)
  })

  it('two tabs on the same URL get distinct entries whose annotations never mix', async () => {
    await createSession()
    const storageA = makeVisitStorage()
    const storageB = makeVisitStorage()

    useVisitStorage(storageA)
    const tabA = await PageSession.init('https://a.com/x', 'X')
    useVisitStorage(storageB)
    const tabB = await PageSession.init('https://a.com/x', 'X')

    expect(tabA.page.page_id).not.toBe(tabB.page.page_id)

    tabA.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'from A' })
    tabB.addNote({ id: 'N1', attached_to: null, anchor: { x: 3, y: 4 }, text: 'from B' })
    await tabA.flush()
    await tabB.flush()

    const s = (await loadSession())!
    expect(s.pages).toHaveLength(2)
    const a = s.pages.find((p) => p.page_id === tabA.page.page_id)!
    const b = s.pages.find((p) => p.page_id === tabB.page.page_id)!
    expect(a.notes.map((n) => n.text)).toEqual(['from A'])
    expect(b.notes.map((n) => n.text)).toEqual(['from B'])
  })

  it("a tab's flush preserves an entry another tab wrote to storage", async () => {
    await createSession()
    const storageA = makeVisitStorage()
    const storageB = makeVisitStorage()

    useVisitStorage(storageA)
    const tabA = await PageSession.init('https://a.com/x', 'X') // pA, not yet saved
    useVisitStorage(storageB)
    const tabB = await PageSession.init('https://a.com/y', 'Y')
    tabB.addNote({ id: 'N1', attached_to: null, anchor: { x: 0, y: 0 }, text: 'B page' })
    await tabB.flush() // storage now has tabB's entry; tabA's in-memory session does NOT know it

    tabA.addNote({ id: 'N1', attached_to: null, anchor: { x: 0, y: 0 }, text: 'A page' })
    await tabA.flush()

    const s = (await loadSession())!
    const ids = s.pages.map((p) => p.page_id)
    expect(s.pages).toHaveLength(2)
    expect(ids).toContain(tabA.page.page_id)
    expect(ids).toContain(tabB.page.page_id)
    // Neither tab clobbered the other's annotations.
    expect(s.pages.find((p) => p.page_id === tabB.page.page_id)!.notes[0]!.text).toBe('B page')
    expect(s.pages.find((p) => p.page_id === tabA.page.page_id)!.notes[0]!.text).toBe('A page')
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
    const firstId = ps.page.page_id
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    ps.addNote({ id: 'N2', attached_to: null, anchor: { x: 3, y: 4 }, text: 'bye' })
    await ps.onUrlChange('https://a.com/y', 'Y') // a new entry becomes current
    expect(ps.page.page_id).not.toBe(firstId)
    ps.removeFromPage(firstId, 'notes', 'N1')
    await ps.flush()
    const s = await loadSession()
    const first = s!.pages.find((p) => p.page_id === firstId)!
    expect(first.notes.map((n) => n.id)).toEqual(['N2'])
  })

  it('removeFromPage also works for the current page across all kinds', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addDrawing({ id: 'D1', type: 'rect', color: '#f00', points: [[0, 0], [1, 1]] })
    ps.removeFromPage(ps.page.page_id, 'drawings', 'D1')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.drawings).toHaveLength(0)
  })

  it('editNoteInPage updates a note text and persists', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    ps.editNoteInPage(ps.page.page_id, 'N1', 'edited text')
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
