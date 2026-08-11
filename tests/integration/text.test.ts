// tests/integration/text.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { TextController } from '../../src/content/modes/text'
import type { Note } from '../../src/shared/types'

describe('TextController', () => {
  let notes: Note[]
  let ctl: TextController
  let layer: HTMLElement
  beforeEach(() => {
    notes = []
    layer = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => `N${notes.length + 1}`,
      findPinnedAt: () => null,
      annotationLayer: layer,
    })
  })

  it('creates a floating note at document coordinates', () => {
    Object.defineProperty(window, 'scrollY', { value: 100, configurable: true })
    ctl.beginNote(50, 60)          // viewport coords from click
    ctl.commitNote('Feels cramped')
    expect(notes[0]).toMatchObject({
      id: 'N1', attached_to: null, anchor: { x: 50, y: 160 }, text: 'Feels cramped',
    })
  })

  it('creates an element note when clicking a pinned element', () => {
    ctl = new TextController({
      getNotes: () => notes, addNote: (n) => notes.push(n),
      nextId: () => 'N1', findPinnedAt: () => 'E3',
      annotationLayer: document.createElement('div'),
    })
    ctl.beginNote(10, 10)
    ctl.commitNote('Align this')
    expect(notes[0]).toMatchObject({ id: 'N1', attached_to: 'E3', text: 'Align this' })
    expect(notes[0]!.anchor).toBeUndefined()
  })

  it('empty text cancels instead of creating a note', () => {
    ctl.beginNote(0, 0)
    ctl.commitNote('   ')
    expect(notes).toHaveLength(0)
  })

  it('positions an element-attached note adjacent to its element bbox', () => {
    const layer = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => 'N1',
      findPinnedAt: () => 'E3',
      annotationLayer: layer,
      getElementBbox: (id) => (id === 'E3' ? { x: 200, y: 120, w: 40, h: 30 } : null),
    })
    ctl.beginNote(10, 10)
    ctl.commitNote('Align this')
    const box = layer.querySelector('[data-note-id]') as HTMLElement | null
    expect(box).not.toBeNull()
    // left = bbox.x + bbox.w + 8 = 200 + 40 + 8; top = bbox.y = 120
    expect(box!.style.left).toBe('248px')
    expect(box!.style.top).toBe('120px')
  })

  it('deletes a note: removeNote dep is called and the box is removed', () => {
    const removed: string[] = []
    const layer2 = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => 'N1',
      findPinnedAt: () => null,
      annotationLayer: layer2,
      removeNote: (id) => {
        removed.push(id)
        notes = notes.filter((n) => n.id !== id)
      },
    })
    ctl.beginNote(10, 10)
    ctl.commitNote('to be deleted')
    const box = layer2.querySelector('[data-note-id]') as HTMLElement | null
    expect(box).not.toBeNull()
    const del = box!.querySelector('.annotate-note-delete') as HTMLElement | null
    expect(del).not.toBeNull()
    del!.click()
    expect(removed).toEqual(['N1'])
    expect(layer2.querySelector('[data-note-id]')).toBeNull()
  })

  it('hideEditor/showEditor hide the open editor but preserve the textarea value', () => {
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    expect(editor).not.toBeNull()
    const textarea = editor!.querySelector('textarea') as HTMLTextAreaElement | null
    expect(textarea).not.toBeNull()
    textarea!.value = 'half-typed note'

    ctl.hideEditor()
    expect(editor!.style.visibility).toBe('hidden')

    ctl.showEditor()
    expect(editor!.style.visibility).not.toBe('hidden')
    // The user's in-progress text must survive the hide/show round-trip.
    expect(textarea!.value).toBe('half-typed note')
  })

  it('hideEditor/showEditor use visibility, not display, so the editor\'s CSS entrance animation never replays', () => {
    // Regression guard for the auto-capture flicker bug: display:none/'' cancels
    // and restarts the editor's one-shot entrance animation (annotate-pop), so
    // every capture read as the editor popping in afresh. NOTE: visibility does
    // NOT preserve focus (Chrome's focus-fixup rule blurs anything that stops
    // being rendered) — that is handled explicitly by the save/restore covered in
    // the next test, not by this property choice.
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    expect(editor!.style.display).toBe('')

    ctl.hideEditor()
    expect(editor!.style.display).toBe('')

    ctl.showEditor()
    expect(editor!.style.display).toBe('')
  })

  it('restores focus and caret position when the textarea held focus at hide time', () => {
    // hideEditor resolves the focus owner via editorEl.getRootNode() (the closed
    // shadow root in production). The shared fixture's layer is detached, whose
    // root has no activeElement — attach it so the root is `document` here.
    document.body.appendChild(layer)
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    const textarea = editor!.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'half-typed note'
    textarea.setSelectionRange(5, 10)

    // happy-dom does not move document.activeElement on .focus(), so stub the
    // focus owner to model a real browser where the caret is in the textarea.
    const activeSpy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(textarea)
    ctl.hideEditor()
    activeSpy.mockRestore()

    // Simulate the browser's focus fixup: the caret is gone while hidden.
    textarea.setSelectionRange(0, 0)
    const focusSpy = vi.spyOn(textarea, 'focus')

    ctl.showEditor()

    expect(focusSpy).toHaveBeenCalled()
    expect(textarea.selectionStart).toBe(5)
    expect(textarea.selectionEnd).toBe(10)
  })

  it('does not steal focus back when the user was focused elsewhere at hide time', () => {
    // Restoring focus unconditionally would yank the caret out of whatever the
    // user moved to (e.g. a page input) — worse than the blur it fixes.
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    const textarea = editor!.querySelector('textarea') as HTMLTextAreaElement
    ctl.hideEditor() // activeElement is <body> here, not the textarea

    const focusSpy = vi.spyOn(textarea, 'focus')
    ctl.showEditor()
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('cancelNoteFor closes a pending editor belonging to the undone element', () => {
    // Undoing a pin must take its auto-opened editor with it, or a later commit
    // would create a note attached to an element that no longer exists.
    ctl.beginNoteFor('E1')
    expect(ctl.isEditing).toBe(true)
    ctl.cancelNoteFor('E1')
    expect(ctl.isEditing).toBe(false)
    expect(layer.querySelector('.annotate-note-editor')).toBeNull()
  })

  it('cancelNoteFor leaves an editor belonging to a different element alone', () => {
    ctl.beginNoteFor('E2')
    ctl.cancelNoteFor('E1')
    expect(ctl.isEditing).toBe(true)
  })

  it('cancelNoteFor does not touch a floating (unattached) editor', () => {
    ctl.beginNote(10, 10)
    ctl.cancelNoteFor('E1')
    expect(ctl.isEditing).toBe(true)
  })

  it('hideEditor/showEditor are no-ops when no editor is open', () => {
    expect(() => {
      ctl.hideEditor()
      ctl.showEditor()
    }).not.toThrow()
  })

  it('opens the editor in document coordinates (absolute), offset by scroll', () => {
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 200, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    ctl.beginNote(50, 60)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    expect(editor).not.toBeNull()
    expect(editor!.style.position).toBe('absolute')
    // docX = 50 + 0 = 50; docY = 60 + 200 = 260 — inside viewport, no clamp.
    expect(editor!.style.left).toBe('50px')
    expect(editor!.style.top).toBe('260px')
  })

  it('clamps the editor within the viewport at open time (bottom-right edge)', () => {
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true })
    ctl.beginNote(390, 295) // near the bottom-right corner
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    expect(editor).not.toBeNull()
    // x = min(390, 0 + 400 - 280) = 120; y = min(295, 0 + 300 - 140) = 160
    expect(editor!.style.left).toBe('120px')
    expect(editor!.style.top).toBe('160px')
  })

  it('beginNoteFor attaches to the element and opens the editor beside its bbox', () => {
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 2000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 2000, configurable: true })
    const layer2 = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => 'N1',
      findPinnedAt: () => null, // no click hit-test — attaches directly by id
      annotationLayer: layer2,
      getElementBbox: (id) => (id === 'E5' ? { x: 200, y: 120, w: 40, h: 30 } : null),
    })
    ctl.beginNoteFor('E5')
    const editor = layer2.querySelector('.annotate-note-editor') as HTMLElement | null
    expect(editor).not.toBeNull()
    expect(editor!.style.position).toBe('absolute')
    // left = bbox.x + bbox.w + 8 = 248; top = bbox.y = 120
    expect(editor!.style.left).toBe('248px')
    expect(editor!.style.top).toBe('120px')
    // Placeholder for the pin→note cadence.
    const ta = editor!.querySelector('textarea') as HTMLTextAreaElement
    expect(ta.placeholder).toContain('Esc to skip')
    // Committing attaches the note to the right element id.
    ctl.commitNote('needs alignment')
    expect(notes[0]).toMatchObject({ id: 'N1', attached_to: 'E5', text: 'needs alignment' })
    expect(notes[0]!.anchor).toBeUndefined()
  })

  it('beginNoteFor: empty commit skips without creating a note (pin stays)', () => {
    ctl.beginNoteFor('E9')
    ctl.commitNote('   ')
    expect(notes).toHaveLength(0)
    expect(layer.querySelector('.annotate-note-editor')).toBeNull()
  })

  it('editor shows three priority chips; selecting one stores it on the note', () => {
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement
    const chips = editor.querySelectorAll('.annotate-note-priority-chip')
    expect(chips).toHaveLength(3)
    const p2 = editor.querySelector('.annotate-note-priority-chip[data-priority="2"]') as HTMLElement
    p2.click()
    expect(p2.getAttribute('aria-pressed')).toBe('true')
    ctl.commitNote('important thing')
    expect(notes[0]).toMatchObject({ id: 'N1', text: 'important thing', priority: 2 })
  })

  it('clicking the active priority chip clears the selection', () => {
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement
    const p1 = editor.querySelector('.annotate-note-priority-chip[data-priority="1"]') as HTMLElement
    p1.click()
    p1.click() // toggle off
    ctl.commitNote('no priority')
    expect(notes[0]!.priority).toBeUndefined()
  })

  it('unprioritized notes carry no priority key', () => {
    ctl.beginNote(10, 10)
    ctl.commitNote('plain')
    expect(notes[0]).not.toHaveProperty('priority')
  })

  it('Cmd/Ctrl+3 in the textarea sets priority without typing', () => {
    ctl.beginNote(10, 10)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement
    const ta = editor.querySelector('textarea') as HTMLTextAreaElement
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: '3', metaKey: true, bubbles: true }))
    const p3 = editor.querySelector('.annotate-note-priority-chip[data-priority="3"]') as HTMLElement
    expect(p3.getAttribute('aria-pressed')).toBe('true')
    ctl.commitNote('urgent-ish')
    expect(notes[0]!.priority).toBe(3)
  })

  it('renderNote shows a priority chip and tints the box border', () => {
    notes.push({ id: 'N9', attached_to: null, anchor: { x: 5, y: 5 }, text: 'x', priority: 1 })
    ctl.renderAll()
    const box = layer.querySelector('[data-note-id="N9"]') as HTMLElement
    const chip = box.querySelector('.annotate-note-priority-badge') as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip.textContent).toBe('P1')
    // Border tints to the P1 color — now Orbiter's orange P1 (#d97a0b); red is
    // reserved for critical/escalated (DESIGN_OVERHAUL_PLAN.md §1).
    expect(box.style.borderColor).toBe('#d97a0b')
  })

  it('opens the editor beside an element-attached note bbox (document coords)', () => {
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 2000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 2000, configurable: true })
    const layer2 = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => 'N1',
      findPinnedAt: () => 'E3',
      annotationLayer: layer2,
      getElementBbox: (id) => (id === 'E3' ? { x: 200, y: 120, w: 40, h: 30 } : null),
    })
    ctl.beginNote(10, 10)
    const editor = layer2.querySelector('.annotate-note-editor') as HTMLElement | null
    expect(editor).not.toBeNull()
    expect(editor!.style.position).toBe('absolute')
    // left = bbox.x + bbox.w + 8 = 248; top = bbox.y = 120
    expect(editor!.style.left).toBe('248px')
    expect(editor!.style.top).toBe('120px')
  })

  it('renderNote for a far-right element places the note fully inside page width (flips left)', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 2000, configurable: true })
    const layer2 = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => 'N1',
      findPinnedAt: () => 'E7',
      annotationLayer: layer2,
      // Element hugs the right edge: bbox.x + bbox.w = 1000.
      getElementBbox: (id) => (id === 'E7' ? { x: 960, y: 120, w: 40, h: 30 } : null),
    })
    ctl.beginNote(10, 10)
    ctl.commitNote('right-edge element')
    const box = layer2.querySelector('[data-note-id]') as HTMLElement
    expect(box).not.toBeNull()
    // RIGHT (960+40+8=1008 → +240 = 1248 > 1000) overflows, so it flips LEFT:
    // x = 960 - 240 - 8 = 712, y = bbox.y = 120.
    const left = parseFloat(box.style.left)
    expect(box.style.left).toBe('712px')
    expect(box.style.top).toBe('120px')
    // Fully inside the page width (nominal note width 240).
    expect(left + 240).toBeLessThanOrEqual(1000)
  })

  it('editor for a far-right element opens to the LEFT of the element', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 2000, configurable: true })
    const layer2 = document.createElement('div')
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => 'N1',
      findPinnedAt: () => null,
      annotationLayer: layer2,
      getElementBbox: (id) => (id === 'E7' ? { x: 960, y: 120, w: 40, h: 30 } : null),
    })
    ctl.beginNoteFor('E7')
    const editor = layer2.querySelector('.annotate-note-editor') as HTMLElement
    expect(editor).not.toBeNull()
    // RIGHT (960+40+8=1008 → +280 = 1288 > 1000) overflows → flips LEFT:
    // x = 960 - 280 - 8 = 672 (< bbox.x = 960), y = 120.
    expect(editor.style.left).toBe('672px')
    expect(editor.style.top).toBe('120px')
    expect(parseFloat(editor.style.left)).toBeLessThan(960)
  })

  it('floating note render near the right edge is clamped; stored anchor stays raw', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 2000, configurable: true })
    // Raw click point sits near the right edge — would clip if rendered as-is.
    notes.push({ id: 'N4', attached_to: null, anchor: { x: 990, y: 50 }, text: 'edge note' })
    ctl.renderAll()
    const box = layer.querySelector('[data-note-id="N4"]') as HTMLElement
    expect(box).not.toBeNull()
    // Clamp: x = min(990, 1000 - 240 - 8 = 752) = 752; top stays anchor.y.
    expect(box.style.left).toBe('752px')
    expect(box.style.top).toBe('50px')
    // The STORED anchor is untouched — export coordinates keep the raw point.
    expect(notes[0]!.anchor).toEqual({ x: 990, y: 50 })
  })
})
