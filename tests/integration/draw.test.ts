// tests/integration/draw.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { DrawController } from '../../src/content/modes/draw'
import type { Drawing } from '../../src/shared/types'

describe('DrawController', () => {
  let drawings: Drawing[]
  let ctl: DrawController
  beforeEach(() => {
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
    Object.defineProperty(window, 'scrollY', { value: 500, configurable: true })
    ctl.pointerDown(10, 20); ctl.pointerMove(15, 25); ctl.pointerUp()
    expect(drawings).toHaveLength(1)
    expect(drawings[0]).toMatchObject({ id: 'D1', type: 'pen', points: [[10, 520], [15, 525]] })
  })

  it('records an arrow as two points', () => {
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    ctl.setTool('arrow')
    ctl.pointerDown(0, 0); ctl.pointerMove(50, 50); ctl.pointerMove(100, 80); ctl.pointerUp()
    expect(drawings[0]).toMatchObject({ type: 'arrow', points: [[0, 0], [100, 80]] })
  })

  it('undo removes the last stroke', () => {
    // strokes need ≥2 points to record, so each includes a move
    ctl.pointerDown(0, 0); ctl.pointerMove(1, 1); ctl.pointerUp()
    ctl.pointerDown(5, 5); ctl.pointerMove(6, 6); ctl.pointerUp()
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
})
