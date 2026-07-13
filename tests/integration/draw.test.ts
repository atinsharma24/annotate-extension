// tests/integration/draw.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { DrawController } from '../../src/content/modes/draw'
import type { Drawing } from '../../src/shared/types'

function setScroll(x: number, y: number): void {
  Object.defineProperty(window, 'scrollX', { value: x, configurable: true })
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
}

describe('DrawController', () => {
  let drawings: Drawing[]
  let ctl: DrawController
  beforeEach(() => {
    setScroll(0, 0)
    drawings = []
    ctl = new DrawController({
      getDrawings: () => drawings,
      addDrawing: (d) => drawings.push(d),
      removeLast: () => drawings.pop(),
      nextId: () => `D${drawings.length + 1}`,
      canvas: document.createElement('canvas'),
    })
  })

  it('records a pen stroke in document coordinates', () => {
    ctl.setTool('pen')
    setScroll(0, 500)
    ctl.pointerDown(10, 20); ctl.pointerMove(15, 25); ctl.pointerUp()
    expect(drawings).toHaveLength(1)
    expect(drawings[0]).toMatchObject({ id: 'D1', type: 'pen', points: [[10, 520], [15, 525]] })
  })

  it('records an arrow as two points', () => {
    setScroll(0, 0)
    ctl.setTool('arrow')
    ctl.pointerDown(0, 0); ctl.pointerMove(50, 50); ctl.pointerMove(100, 80); ctl.pointerUp()
    expect(drawings[0]).toMatchObject({ type: 'arrow', points: [[0, 0], [100, 80]] })
  })

  it('undo removes the last stroke', () => {
    ctl.setTool('pen')
    // strokes need ≥2 points to record, so each includes a move
    ctl.pointerDown(0, 0); ctl.pointerMove(1, 1); ctl.pointerUp()
    ctl.pointerDown(50, 50); ctl.pointerMove(60, 60); ctl.pointerUp()
    ctl.undo()
    expect(drawings).toHaveLength(1)
  })

  it('pointerMove without pointerDown is a no-op', () => {
    ctl.pointerMove(5, 5)
    ctl.pointerUp()
    expect(drawings).toHaveLength(0)
  })

  it('ignores zero-length strokes', () => {
    ctl.pointerDown(10, 10); ctl.pointerUp()
    // single point pen stroke is kept as a dot? No — v1: require ≥2 points
    expect(drawings).toHaveLength(0)
  })

  // --- v1.1 shapes-first behavior ---

  it('default tool is rect', () => {
    ctl.pointerDown(10, 10); ctl.pointerMove(60, 40); ctl.pointerUp()
    expect(drawings).toHaveLength(1)
    expect(drawings[0]!.type).toBe('rect')
  })

  it('records a rect as [start, end] doc coords', () => {
    setScroll(0, 100)
    ctl.setTool('rect')
    ctl.pointerDown(10, 10); ctl.pointerMove(30, 20); ctl.pointerMove(60, 40); ctl.pointerUp()
    expect(drawings[0]).toMatchObject({ type: 'rect', points: [[10, 110], [60, 140]] })
  })

  it('records an ellipse as [start, end] doc coords', () => {
    ctl.setTool('ellipse')
    ctl.pointerDown(5, 5); ctl.pointerMove(80, 60); ctl.pointerUp()
    expect(drawings[0]).toMatchObject({ type: 'ellipse', points: [[5, 5], [80, 60]] })
  })

  it('records a highlight as [start, end] doc coords', () => {
    ctl.setTool('highlight')
    ctl.pointerDown(0, 0); ctl.pointerMove(100, 20); ctl.pointerUp()
    expect(drawings[0]).toMatchObject({ type: 'highlight', points: [[0, 0], [100, 20]] })
  })

  it('hitTest finds a shape and returns null on empty space', () => {
    drawings.push({ id: 'D1', type: 'rect', color: '#ff3333', points: [[100, 100], [200, 200]] })
    expect(ctl.hitTest(150, 150)).toBe('D1')
    expect(ctl.hitTest(400, 400)).toBeNull()
  })

  it('pointerDown on a shape selects and drags it, persisting via updateDrawing', () => {
    const updateDrawing = vi.fn()
    drawings.push({ id: 'D1', type: 'rect', color: '#ff3333', points: [[100, 100], [200, 200]] })
    ctl = new DrawController({
      getDrawings: () => drawings,
      addDrawing: (d) => drawings.push(d),
      removeLast: () => drawings.pop(),
      nextId: () => `D${drawings.length + 1}`,
      canvas: document.createElement('canvas'),
      updateDrawing,
    })
    ctl.pointerDown(150, 150)
    expect(ctl.selectedId).toBe('D1')
    ctl.pointerMove(160, 220) // +10, +70
    ctl.pointerUp()
    expect(drawings).toHaveLength(1)
    expect(drawings[0]!.points).toEqual([[110, 170], [210, 270]])
    expect(updateDrawing).toHaveBeenCalledWith(drawings[0])
  })

  it('pointerDown on empty space clears selection and draws', () => {
    drawings.push({ id: 'D1', type: 'rect', color: '#ff3333', points: [[100, 100], [200, 200]] })
    ctl.select('D1')
    expect(ctl.selectedId).toBe('D1')
    ctl.setTool('rect')
    ctl.pointerDown(400, 400); ctl.pointerMove(450, 430); ctl.pointerUp()
    expect(ctl.selectedId).toBeNull()
    expect(drawings).toHaveLength(2)
    expect(drawings[1]).toMatchObject({ type: 'rect', points: [[400, 400], [450, 430]] })
  })

  it('deleteSelected removes via removeDrawing', () => {
    const removeDrawing = vi.fn((id: string) => {
      const i = drawings.findIndex((d) => d.id === id)
      if (i >= 0) drawings.splice(i, 1)
    })
    drawings.push({ id: 'D1', type: 'rect', color: '#ff3333', points: [[0, 0], [10, 10]] })
    drawings.push({ id: 'D2', type: 'ellipse', color: '#ff3333', points: [[20, 20], [40, 40]] })
    ctl = new DrawController({
      getDrawings: () => drawings,
      addDrawing: (d) => drawings.push(d),
      removeLast: () => drawings.pop(),
      nextId: () => `D${drawings.length + 1}`,
      canvas: document.createElement('canvas'),
      removeDrawing,
    })
    ctl.select('D1')
    ctl.deleteSelected()
    expect(removeDrawing).toHaveBeenCalledWith('D1')
    expect(drawings.map((d) => d.id)).toEqual(['D2'])
    expect(ctl.selectedId).toBeNull()
  })

  it('onSelectionChange fires with bbox then null', () => {
    drawings.push({ id: 'D1', type: 'rect', color: '#ff3333', points: [[100, 100], [200, 240]] })
    const cb = vi.fn()
    ctl.onSelectionChange(cb)
    ctl.select('D1')
    expect(cb).toHaveBeenLastCalledWith('D1', { x: 100, y: 100, w: 100, h: 140 })
    ctl.select(null)
    expect(cb).toHaveBeenLastCalledWith(null, null)
  })
})
