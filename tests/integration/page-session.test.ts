// tests/integration/page-session.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { __resetChromeStore } from '../setup'
import { PageSession } from '../../src/content/page-session'
import { createSession, loadSession, saveSession, discardSession } from '../../src/shared/session'

const note = (id: string, text: string): Parameters<PageSession['addNote']>[0] => ({
  id,
  attached_to: null,
  anchor: { x: 1, y: 2 },
  text,
})

describe('PageSession (URL-keyed continuity)', () => {
  beforeEach(() => {
    __resetChromeStore()
    vi.useFakeTimers()
  })

  it('creates a page entry for the current url and persists annotations debounced', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'hi'))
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

  it('onUrlChange to an UNSEEN url starts a new distinct page entry', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    const firstId = ps.page.page_id
    ps.addNote(note('N1', 'hi'))
    await ps.onUrlChange('https://a.com/y', 'Y')
    const s = await loadSession()
    expect(s!.pages).toHaveLength(2)
    expect(s!.pages[0]!.page_id).toBe(firstId)
    expect(ps.page.page_id).not.toBe(firstId) // current is the new entry
    expect(s!.pages[1]!.page_id).toBe(ps.page.page_id)
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('onUrlChange to a PREVIOUSLY-SEEN url rebinds to that entry (annotations restore, same page_id)', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    const idX = ps.page.page_id
    ps.addNote(note('N1', 'on X'))
    await ps.onUrlChange('https://a.com/y', 'Y') // leave X → fresh Y entry
    const idY = ps.page.page_id
    expect(idY).not.toBe(idX)
    ps.addNote(note('N2', 'on Y'))
    await ps.onUrlChange('https://a.com/x', 'X') // BACK to X → rebind, not a new entry
    expect(ps.page.page_id).toBe(idX)
    expect(ps.page.notes.map((n) => n.text)).toEqual(['on X']) // restored
    const s = await loadSession()
    expect(s!.pages).toHaveLength(2) // no third entry created for the revisit
  })

  it('init on a url that already exists in the loaded session rebinds to it (reload / reopen)', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'hi'))
    await ps.flush()
    // Re-init on the same URL (reload, re-injection) → rebind, no new entry.
    const ps2 = await PageSession.init('https://a.com/x', 'X')
    expect(ps2.page.page_id).toBe(ps.page.page_id)
    expect(ps2.page.notes).toHaveLength(1)
    expect((await loadSession())!.pages).toHaveLength(1)
  })

  it('two tabs on the same URL SHARE that URL entry; different URLs never mix', async () => {
    await createSession()
    // Tab A pins the page and persists it.
    const tabA = await PageSession.init('https://a.com/x', 'X')
    tabA.addNote(note('N1', 'from A'))
    await tabA.flush()
    // Tab B opens the same URL → rebinds to A's entry (same page = same feedback).
    const tabB = await PageSession.init('https://a.com/x', 'X')
    expect(tabB.page.page_id).toBe(tabA.page.page_id)
    expect(tabB.page.notes.map((n) => n.text)).toEqual(['from A'])
    // A DIFFERENT URL is always a distinct entry, never shared.
    const tabC = await PageSession.init('https://a.com/y', 'Y')
    expect(tabC.page.page_id).not.toBe(tabA.page.page_id)
  })

  it('flush after a rebind preserves other pages', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'X1'))
    await ps.onUrlChange('https://a.com/y', 'Y')
    ps.addNote(note('N2', 'Y1'))
    await ps.onUrlChange('https://a.com/x', 'X') // rebind to X
    ps.addNote(note('N3', 'X2'))
    await ps.flush()
    const s = (await loadSession())!
    expect(s.pages).toHaveLength(2)
    const x = s.pages.find((p) => p.url === 'https://a.com/x')!
    const y = s.pages.find((p) => p.url === 'https://a.com/y')!
    expect(x.notes.map((n) => n.text)).toEqual(['X1', 'X2'])
    expect(y.notes.map((n) => n.text)).toEqual(['Y1'])
  })

  it("a tab's flush preserves an entry another tab wrote to storage", async () => {
    await createSession()
    const tabA = await PageSession.init('https://a.com/x', 'X') // pA, not yet saved
    const tabB = await PageSession.init('https://a.com/y', 'Y')
    tabB.addNote(note('N1', 'B page'))
    await tabB.flush() // storage now has tabB's entry; tabA's in-memory session does NOT know it

    tabA.addNote(note('N1', 'A page'))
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
    ps.addNote(note('N1', 'hi'))
    await ps.flush()
    // simulate background CAPTURE_PAGE write
    const stored = (await loadSession())!
    stored.pages[0]!.screenshot = 'data:image/png;base64,xxx'
    stored.pages[0]!.captured_at = '2026-07-13T15:00:00Z'
    stored.pages[0]!.viewport = { width: 100, height: 100, dpr: 1 }
    stored.pages[0]!.scroll = { x: 0, y: 640 }
    stored.pages[0]!.document_size = { width: 1440, height: 4200 }
    await saveSession(stored)
    // content mutates and flushes again — must NOT clobber
    ps.addNote(note('N2', 'more'))
    await ps.flush()
    const after = (await loadSession())!
    expect(after.pages[0]!.screenshot).toBe('data:image/png;base64,xxx')
    expect(after.pages[0]!.captured_at).toBe('2026-07-13T15:00:00Z')
    expect(after.pages[0]!.scroll).toEqual({ x: 0, y: 640 })
    expect(after.pages[0]!.document_size).toEqual({ width: 1440, height: 4200 })
    expect(after.pages[0]!.notes).toHaveLength(2)
  })

  it('removeNote deletes a note by id and persists the removal', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'hi'))
    ps.addNote(note('N2', 'bye'))
    ps.removeNote('N1')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.notes.map((n) => n.id)).toEqual(['N2'])
  })

  it('removeFromPage deletes an item from a non-current page and persists', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    const firstId = ps.page.page_id
    ps.addNote(note('N1', 'hi'))
    ps.addNote(note('N2', 'bye'))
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
    ps.addNote(note('N1', 'hi'))
    ps.editNoteInPage(ps.page.page_id, 'N1', 'edited text')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.notes[0]!.text).toBe('edited text')
  })

  it('editNoteInPage sets, clears, and leaves priority alone (tri-state)', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'hi'))
    // Set.
    ps.editNoteInPage(ps.page.page_id, 'N1', 'hi', 2)
    expect(ps.page.notes[0]!.priority).toBe(2)
    // Omit (undefined) → priority untouched.
    ps.editNoteInPage(ps.page.page_id, 'N1', 'hi again')
    expect(ps.page.notes[0]!.priority).toBe(2)
    // Clear (null) → key removed, not left as undefined.
    ps.editNoteInPage(ps.page.page_id, 'N1', 'hi again', null)
    expect(ps.page.notes[0]!).not.toHaveProperty('priority')
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.notes[0]!).not.toHaveProperty('priority')
  })

  it('removeElementCascade drops the element and its attached notes, returns ids', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addPinned({
      id: 'E1', selector: '.x', tag: 'div', element_id: null, classes: [],
      bbox_viewport: { x: 0, y: 0, w: 1, h: 1 }, bbox_document: { x: 0, y: 0, w: 1, h: 1 },
      text_excerpt: '', computed_css: {}, parent_layout: {},
    })
    ps.addNote({ id: 'N1', attached_to: 'E1', text: 'on E1' })
    ps.addNote({ id: 'N2', attached_to: null, anchor: { x: 1, y: 1 }, text: 'floating' })
    const removed = ps.removeElementCascade(ps.page.page_id, 'E1')
    expect(removed).toEqual(['N1'])
    expect(ps.page.elements).toHaveLength(0)
    expect(ps.page.notes.map((n) => n.id)).toEqual(['N2'])
    await ps.flush()
    const s = await loadSession()
    expect(s!.pages[0]!.elements).toHaveLength(0)
    expect(s!.pages[0]!.notes.map((n) => n.id)).toEqual(['N2'])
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
    ps.addNote(note('N1', 'hi'))
    await discardSession()
    await ps.flush()
    expect(await loadSession()).toBeNull()
  })

  it('flush preserves BOTH capture-owned intake fields (scroll/document_size) AND v1.6 context fields', async () => {
    // Clobber-guard for the merge's top risk: a debounced content flush racing a
    // background CAPTURE stamp must re-adopt EVERY capture-owned field, or it
    // writes this tab's in-memory nulls back over the values the background just
    // stamped. Covers the design intake fields (scroll/document_size) AND the
    // v1.6 context fields in a single race.
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'hi'))
    await ps.flush()
    // Simulate the background CAPTURE_PAGE stamp on the same page.
    const stored = (await loadSession())!
    stored.pages[0]!.screenshot = 'data:image/png;base64,xxx'
    stored.pages[0]!.captured_at = '2026-07-13T15:00:00Z'
    stored.pages[0]!.viewport = { width: 1440, height: 900, dpr: 2 }
    stored.pages[0]!.scroll = { x: 0, y: 640 }
    stored.pages[0]!.document_size = { width: 1440, height: 4200 }
    stored.pages[0]!.build = { sha: 'abc1234def', source: 'meta' }
    stored.pages[0]!.environment = 'local'
    stored.pages[0]!.console_log = [{ ts: 't', kind: 'console.error', message: 'boom' }]
    stored.pages[0]!.collector_error = 'partial'
    await saveSession(stored)
    // Content still holds null scroll/document_size/context — the clobber vector.
    ps.addNote(note('N2', 'more'))
    await ps.flush()
    const after = (await loadSession())!
    // Intake fields — FAIL without the mergeCaptureFieldsInto fix.
    expect(after.pages[0]!.scroll).toEqual({ x: 0, y: 640 })
    expect(after.pages[0]!.document_size).toEqual({ width: 1440, height: 4200 })
    // Pre-existing capture fields — regression guard.
    expect(after.pages[0]!.screenshot).toBe('data:image/png;base64,xxx')
    expect(after.pages[0]!.viewport).toEqual({ width: 1440, height: 900, dpr: 2 })
    expect(after.pages[0]!.captured_at).toBe('2026-07-13T15:00:00Z')
    // v1.6 context fields.
    expect(after.pages[0]!.build).toEqual({ sha: 'abc1234def', source: 'meta' })
    expect(after.pages[0]!.environment).toBe('local')
    expect(after.pages[0]!.console_log).toEqual([{ ts: 't', kind: 'console.error', message: 'boom' }])
    expect(after.pages[0]!.collector_error).toBe('partial')
    // Content annotations not clobbered by the capture merge.
    expect(after.pages[0]!.notes.map((n) => n.text)).toEqual(['hi', 'more'])
  })

  it('flush leaves collector_error ABSENT (not undefined) when the stored page has none', async () => {
    // Mirror of the delete-vs-set contract in capture.ts/util.ts: a captured page
    // with no collector error must not leave a `collector_error: undefined` key.
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote(note('N1', 'hi'))
    await ps.flush()
    const stored = (await loadSession())!
    stored.pages[0]!.screenshot = 'data:image/png;base64,xxx'
    stored.pages[0]!.scroll = { x: 0, y: 0 }
    stored.pages[0]!.document_size = { width: 800, height: 600 }
    // No collector_error set on the stored page.
    await saveSession(stored)
    ps.addNote(note('N2', 'more'))
    await ps.flush()
    const after = (await loadSession())!
    expect('collector_error' in after.pages[0]!).toBe(false)
  })
})
