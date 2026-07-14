// tests/unit/undo-stack.test.ts
import { describe, it, expect } from 'vitest'
import { UndoStack, undoFlashLabel, type UndoKind } from '../../src/content/lib/undo-stack'

// A tiny live-set helper: pop() consults isLive; simulate deletions by removing
// ids from these sets.
function liveFrom(ids: { element?: string[]; note?: string[]; drawing?: string[] }) {
  const sets = {
    element: new Set(ids.element ?? []),
    note: new Set(ids.note ?? []),
    drawing: new Set(ids.drawing ?? []),
  }
  const isLive = (kind: UndoKind, id: string): boolean => sets[kind].has(id)
  return { sets, isLive }
}

const noCascade = () => [] as string[]

describe('UndoStack', () => {
  it('push/pop returns the most recent live creation (LIFO)', () => {
    const s = new UndoStack()
    s.push({ kind: 'drawing', id: 'D1' })
    s.push({ kind: 'element', id: 'E1' })
    s.push({ kind: 'note', id: 'N1' })
    const { isLive } = liveFrom({ element: ['E1'], note: ['N1'], drawing: ['D1'] })

    expect(s.pop({ isLive, attachedNoteIds: noCascade })!.entry).toEqual({ kind: 'note', id: 'N1' })
    expect(s.pop({ isLive, attachedNoteIds: noCascade })!.entry).toEqual({ kind: 'element', id: 'E1' })
    expect(s.pop({ isLive, attachedNoteIds: noCascade })!.entry).toEqual({ kind: 'drawing', id: 'D1' })
    expect(s.pop({ isLive, attachedNoteIds: noCascade })).toBeNull()
  })

  it('pop skips dead entries (already deleted via panel/×) until a live one', () => {
    const s = new UndoStack()
    s.push({ kind: 'note', id: 'N1' })
    s.push({ kind: 'drawing', id: 'D1' }) // will be "deleted"
    s.push({ kind: 'element', id: 'E1' }) // will be "deleted"
    // Only N1 survives.
    const { isLive } = liveFrom({ note: ['N1'] })

    const popped = s.pop({ isLive, attachedNoteIds: noCascade })
    expect(popped!.entry).toEqual({ kind: 'note', id: 'N1' })
    // Stack fully drained past the two dead entries.
    expect(s.size).toBe(0)
  })

  it('pop returns null when every entry is dead', () => {
    const s = new UndoStack()
    s.push({ kind: 'note', id: 'N1' })
    s.push({ kind: 'element', id: 'E1' })
    const { isLive } = liveFrom({}) // nothing live
    expect(s.pop({ isLive, attachedNoteIds: noCascade })).toBeNull()
    expect(s.size).toBe(0)
  })

  it('undoing an element cascades its attached notes and prunes their stack entries', () => {
    const s = new UndoStack()
    // Order chosen so the element sits ABOVE its note entry: popping E1 must
    // both report the cascade AND prune N1's now-defunct entry from below it.
    s.push({ kind: 'drawing', id: 'D1' })
    s.push({ kind: 'note', id: 'N1' }) // note attached to E1
    s.push({ kind: 'element', id: 'E1' })
    const { isLive } = liveFrom({ element: ['E1'], note: ['N1'], drawing: ['D1'] })
    const attachedNoteIds = (elId: string): string[] => (elId === 'E1' ? ['N1'] : [])

    const popped = s.pop({ isLive, attachedNoteIds })
    expect(popped!.entry).toEqual({ kind: 'element', id: 'E1' })
    expect(popped!.cascadeNoteIds).toEqual(['N1'])
    // N1's entry was pruned, so the next (and last) live pop is the drawing.
    expect(s.size).toBe(1)
    expect(s.pop({ isLive, attachedNoteIds })!.entry).toEqual({ kind: 'drawing', id: 'D1' })
    expect(s.pop({ isLive, attachedNoteIds })).toBeNull()
  })

  it('clear() empties the stack (per-page reset)', () => {
    const s = new UndoStack()
    s.push({ kind: 'note', id: 'N1' })
    s.push({ kind: 'element', id: 'E1' })
    s.clear()
    expect(s.size).toBe(0)
    const { isLive } = liveFrom({ element: ['E1'], note: ['N1'] })
    expect(s.pop({ isLive, attachedNoteIds: noCascade })).toBeNull()
  })
})

describe('undoFlashLabel', () => {
  it('plain note / drawing / element', () => {
    expect(undoFlashLabel({ entry: { kind: 'note', id: 'N3' }, cascadeNoteIds: [] })).toBe('Undid N3 ✓')
    expect(undoFlashLabel({ entry: { kind: 'drawing', id: 'D2' }, cascadeNoteIds: [] })).toBe('Undid D2 ✓')
    expect(undoFlashLabel({ entry: { kind: 'element', id: 'E1' }, cascadeNoteIds: [] })).toBe('Undid E1 ✓')
  })

  it('element + single note cascade', () => {
    expect(undoFlashLabel({ entry: { kind: 'element', id: 'E3' }, cascadeNoteIds: ['N4'] })).toBe(
      'Undid E3 + note ✓',
    )
  })

  it('element + multiple note cascade', () => {
    expect(
      undoFlashLabel({ entry: { kind: 'element', id: 'E3' }, cascadeNoteIds: ['N4', 'N5'] }),
    ).toBe('Undid E3 + 2 notes ✓')
  })
})
