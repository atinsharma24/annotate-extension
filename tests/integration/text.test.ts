// tests/integration/text.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { TextController } from '../../src/content/modes/text'
import type { Note } from '../../src/shared/types'

describe('TextController', () => {
  let notes: Note[]
  let ctl: TextController
  beforeEach(() => {
    notes = []
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => `N${notes.length + 1}`,
      findPinnedAt: () => null,
      annotationLayer: document.createElement('div'),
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
})
