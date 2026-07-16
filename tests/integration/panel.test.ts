// tests/integration/panel.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPanel } from '../../src/content/panel'
import type { Session, PageEntry } from '../../src/shared/types'

function makePage(over: Partial<PageEntry>): PageEntry {
  return {
    page_id: 'page-00',
    url: 'https://example.com/',
    title: 'Untitled',
    captured_at: null,
    viewport: null,
    scroll: null,
    document_size: null,
    screenshot: null,
    elements: [],
    drawings: [],
    notes: [],
    ...over,
  }
}

function makeSession(): Session {
  return {
    id: 'sess-1',
    created_at: '2026-07-13T00:00:00.000Z',
    status: 'active',
    environment: null,
    pages: [
      makePage({
        page_id: 'page-01',
        url: 'https://example.com/pricing?tab=year',
        title: 'Pricing — Example',
        captured_at: '2026-07-13T00:01:00.000Z',
        elements: [
          {
            id: 'E1',
            selector: 'main > section.pricing > div.card:nth-child(2)',
            tag: 'div',
            element_id: null,
            classes: ['card'],
            bbox_viewport: { x: 0, y: 0, w: 10, h: 10 },
            bbox_document: { x: 0, y: 0, w: 10, h: 10 },
            text_excerpt: 'Pro plan',
            computed_css: {},
            parent_layout: {},
          },
        ],
        notes: [
          { id: 'N1', attached_to: 'E1', text: 'This price feels too high for the value' },
        ],
      }),
      makePage({
        page_id: 'page-02',
        url: 'https://example.com/checkout',
        title: 'Checkout',
        captured_at: null,
        drawings: [{ id: 'D1', type: 'rect', color: '#ff3333', points: [[0, 0], [10, 10]] }],
      }),
    ],
  }
}

function mkDeps(session: Session, currentPageId = 'page-02') {
  return {
    getSession: () => session,
    getCurrentPageId: () => currentPageId,
    onDeleteElement: vi.fn(),
    onDeleteDrawing: vi.fn(),
    onDeleteNote: vi.fn(),
    onEditNote: vi.fn(),
    onJumpTo: vi.fn(),
  }
}

describe('createPanel', () => {
  let session: Session
  beforeEach(() => {
    session = makeSession()
  })

  it('returns the documented API surface', () => {
    const panel = createPanel(mkDeps(session))
    expect(panel.el).toBeInstanceOf(HTMLElement)
    expect(typeof panel.open).toBe('function')
    expect(typeof panel.close).toBe('function')
    expect(typeof panel.toggle).toBe('function')
    expect(typeof panel.refresh).toBe('function')
    expect(panel.isOpen).toBe(false)
  })

  it('injects a scoped <style> element as the first child of el', () => {
    const panel = createPanel(mkDeps(session))
    const first = panel.el.firstElementChild
    expect(first).toBeInstanceOf(HTMLStyleElement)
    expect((first as HTMLStyleElement).textContent).toContain('.annotate-panel')
  })

  it('renders a header with the page count', () => {
    const panel = createPanel(mkDeps(session))
    panel.refresh()
    const header = panel.el.querySelector('.annotate-panel-header')
    expect(header).not.toBeNull()
    expect(header!.textContent).toContain('Session')
    expect(header!.textContent).toContain('2 pages')
  })

  it('renders one section per page with captured markers', () => {
    const panel = createPanel(mkDeps(session))
    panel.refresh()
    const pages = panel.el.querySelectorAll('.annotate-panel-page')
    expect(pages).toHaveLength(2)

    const p1 = panel.el.querySelector('[data-page-id="page-01"]')!
    const p2 = panel.el.querySelector('[data-page-id="page-02"]')!
    expect(p1.querySelector('.annotate-panel-captured')).not.toBeNull()
    expect(p1.querySelector('.annotate-panel-uncaptured')).toBeNull()
    expect(p2.querySelector('.annotate-panel-uncaptured')).not.toBeNull()
    expect(p2.textContent).toContain('not snapshotted')
  })

  it('highlights the current page', () => {
    const panel = createPanel(mkDeps(session, 'page-02'))
    panel.refresh()
    const p2 = panel.el.querySelector('[data-page-id="page-02"]')!
    const p1 = panel.el.querySelector('[data-page-id="page-01"]')!
    expect(p2.classList.contains('is-current')).toBe(true)
    expect(p1.classList.contains('is-current')).toBe(false)
  })

  it('renders E/N/D chips for the right pages', () => {
    const panel = createPanel(mkDeps(session))
    panel.refresh()
    const p1 = panel.el.querySelector('[data-page-id="page-01"]')!
    const p2 = panel.el.querySelector('[data-page-id="page-02"]')!
    expect(p1.querySelector('[data-kind="element"][data-id="E1"]')).not.toBeNull()
    expect(p1.querySelector('[data-kind="note"][data-id="N1"]')).not.toBeNull()
    expect(p2.querySelector('[data-kind="drawing"][data-id="D1"]')).not.toBeNull()
    // drawing chip shows its shape type
    expect(p2.querySelector('[data-kind="drawing"][data-id="D1"]')!.textContent).toContain('rect')
  })

  it('delete × on the element row calls onDeleteElement and refreshes', () => {
    const deps = mkDeps(session)
    const panel = createPanel(deps)
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="element"][data-id="E1"]')!
    const del = row.querySelector('.annotate-panel-del') as HTMLElement
    expect(del).not.toBeNull()
    // simulate the mutation the caller would perform
    deps.onDeleteElement.mockImplementation((pageId: string, id: string) => {
      const pg = session.pages.find((p) => p.page_id === pageId)!
      pg.elements = pg.elements.filter((e) => e.id !== id)
    })
    del.click()
    expect(deps.onDeleteElement).toHaveBeenCalledWith('page-01', 'E1')
    // refreshed: the row is gone
    expect(panel.el.querySelector('[data-kind="element"][data-id="E1"]')).toBeNull()
  })

  it('editing a note swaps to a textarea and saves via onEditNote', () => {
    const deps = mkDeps(session)
    const panel = createPanel(deps)
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="note"][data-id="N1"]')!
    const edit = row.querySelector('.annotate-panel-edit') as HTMLElement
    expect(edit).not.toBeNull()
    edit.click()
    const ta = row.querySelector('textarea') as HTMLTextAreaElement
    expect(ta).not.toBeNull()
    expect(ta.value).toBe('This price feels too high for the value')
    ta.value = 'Reworded feedback'
    deps.onEditNote.mockImplementation((pageId: string, id: string, text: string) => {
      const pg = session.pages.find((p) => p.page_id === pageId)!
      pg.notes.find((n) => n.id === id)!.text = text
    })
    const save = row.querySelector('.annotate-panel-save') as HTMLElement
    save.click()
    // Panel always passes the editor's priority state (null when unset).
    expect(deps.onEditNote).toHaveBeenCalledWith('page-01', 'N1', 'Reworded feedback', null)
  })

  it('Enter saves the note edit, Esc cancels', () => {
    const deps = mkDeps(session)
    const panel = createPanel(deps)
    panel.refresh()

    // Esc cancels
    let row = panel.el.querySelector('[data-kind="note"][data-id="N1"]')!
    ;(row.querySelector('.annotate-panel-edit') as HTMLElement).click()
    let ta = row.querySelector('textarea') as HTMLTextAreaElement
    ta.value = 'changed'
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(deps.onEditNote).not.toHaveBeenCalled()
    expect(row.querySelector('textarea')).toBeNull()

    // Enter saves
    row = panel.el.querySelector('[data-kind="note"][data-id="N1"]')!
    ;(row.querySelector('.annotate-panel-edit') as HTMLElement).click()
    ta = row.querySelector('textarea') as HTMLTextAreaElement
    ta.value = 'saved via enter'
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(deps.onEditNote).toHaveBeenCalledWith('page-01', 'N1', 'saved via enter', null)
  })

  it('renders a priority chip on prioritized note rows', () => {
    session.pages[0]!.notes[0]!.priority = 1
    const panel = createPanel(mkDeps(session))
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="note"][data-id="N1"]')!
    const chip = row.querySelector('.annotate-panel-priority') as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip.dataset['priority']).toBe('1')
    expect(chip.textContent).toBe('P1')
  })

  it('note edit exposes a priority toggle row and passes the chosen priority', () => {
    const deps = mkDeps(session, 'page-01')
    const panel = createPanel(deps)
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="note"][data-id="N1"]')!
    ;(row.querySelector('.annotate-panel-edit') as HTMLElement).click()
    // Three toggle chips are present.
    const chips = row.querySelectorAll('.annotate-panel-prichip')
    expect(chips).toHaveLength(3)
    // Select P2, then save.
    const p2 = row.querySelector('.annotate-panel-prichip[data-priority="2"]') as HTMLElement
    p2.click()
    ;(row.querySelector('.annotate-panel-save') as HTMLElement).click()
    expect(deps.onEditNote).toHaveBeenCalledWith('page-01', 'N1', 'This price feels too high for the value', 2)
  })

  it('note edit seeds the priority row from the note and clears on re-click', () => {
    session.pages[0]!.notes[0]!.priority = 3
    const deps = mkDeps(session, 'page-01')
    const panel = createPanel(deps)
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="note"][data-id="N1"]')!
    ;(row.querySelector('.annotate-panel-edit') as HTMLElement).click()
    const p3 = row.querySelector('.annotate-panel-prichip[data-priority="3"]') as HTMLElement
    // Seeded active → clicking the active chip clears the selection to null.
    expect(p3.getAttribute('aria-pressed')).toBe('true')
    p3.click()
    ;(row.querySelector('.annotate-panel-save') as HTMLElement).click()
    expect(deps.onEditNote).toHaveBeenCalledWith('page-01', 'N1', 'This price feels too high for the value', null)
  })

  it('row click on the current page jumps via onJumpTo', () => {
    const deps = mkDeps(session, 'page-02')
    const panel = createPanel(deps)
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="drawing"][data-id="D1"]') as HTMLElement
    row.click()
    expect(deps.onJumpTo).toHaveBeenCalledWith('drawing', 'page-02', 'D1')
  })

  it('row click on a NON-current page does not jump', () => {
    const deps = mkDeps(session, 'page-02')
    const panel = createPanel(deps)
    panel.refresh()
    const row = panel.el.querySelector('[data-kind="element"][data-id="E1"]') as HTMLElement
    row.click()
    expect(deps.onJumpTo).not.toHaveBeenCalled()
    // non-current rows are dimmed
    expect(row.classList.contains('is-dim')).toBe(true)
  })

  it('open/close/toggle/isOpen behave', () => {
    const panel = createPanel(mkDeps(session))
    expect(panel.isOpen).toBe(false)
    panel.open()
    expect(panel.isOpen).toBe(true)
    expect(panel.el.classList.contains('is-open')).toBe(true)
    panel.close()
    expect(panel.isOpen).toBe(false)
    expect(panel.el.classList.contains('is-open')).toBe(false)
    panel.toggle()
    expect(panel.isOpen).toBe(true)
    panel.toggle()
    expect(panel.isOpen).toBe(false)
  })

  it('shows an empty state when the session has no annotations', () => {
    const empty: Session = {
      id: 'sess-empty',
      created_at: '2026-07-13T00:00:00.000Z',
      status: 'active',
      environment: null,
      pages: [],
    }
    const panel = createPanel(mkDeps(empty, ''))
    panel.refresh()
    expect(panel.el.textContent).toContain('No annotations yet')
  })

  it('shows the re-snapshot action only on the current page and calls onResnapshot', () => {
    const deps = { ...mkDeps(session, 'page-02'), onResnapshot: vi.fn() }
    const panel = createPanel(deps)
    panel.refresh()
    const p1 = panel.el.querySelector('[data-page-id="page-01"]')!
    const p2 = panel.el.querySelector('[data-page-id="page-02"]')!
    // Non-current page has no re-snapshot action.
    expect(p1.querySelector('.annotate-panel-resnap')).toBeNull()
    // Current page has it.
    const resnap = p2.querySelector('.annotate-panel-resnap') as HTMLElement
    expect(resnap).not.toBeNull()
    expect(resnap.textContent).toContain('Re-snapshot')
    resnap.click()
    expect(deps.onResnapshot).toHaveBeenCalledWith('page-02')
  })

  it('omits the re-snapshot action when onResnapshot is not wired', () => {
    // Default mkDeps has no onResnapshot.
    const panel = createPanel(mkDeps(session, 'page-02'))
    panel.refresh()
    expect(panel.el.querySelector('.annotate-panel-resnap')).toBeNull()
  })

  it('close × in the header closes the panel', () => {
    const panel = createPanel(mkDeps(session))
    panel.open()
    panel.refresh()
    const close = panel.el.querySelector('.annotate-panel-close') as HTMLElement
    expect(close).not.toBeNull()
    close.click()
    expect(panel.isOpen).toBe(false)
  })
})
