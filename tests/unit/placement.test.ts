// tests/unit/placement.test.ts
import { describe, it, expect } from 'vitest'
import { placeBeside } from '../../src/content/lib/placement'

describe('placeBeside', () => {
  const NOTE = { w: 240, h: 80 }

  it('picks RIGHT when there is room', () => {
    const bbox = { x: 100, y: 100, w: 40, h: 30 }
    const page = { width: 1000, height: 2000 }
    // RIGHT: x = 100 + 40 + 8 = 148, y = 100
    expect(placeBeside(bbox, NOTE, page)).toEqual({ x: 148, y: 100 })
  })

  it('flips LEFT when RIGHT overflows the page width', () => {
    const bbox = { x: 900, y: 100, w: 80, h: 30 }
    const page = { width: 1000, height: 2000 }
    // RIGHT: 900 + 80 + 8 = 988 → 988 + 240 = 1228 > 1000 (overflow)
    // LEFT:  900 - 240 - 8 = 652, y = 100
    expect(placeBeside(bbox, NOTE, page)).toEqual({ x: 652, y: 100 })
  })

  it('goes BELOW when both sides overflow (narrow page)', () => {
    const bbox = { x: 40, y: 100, w: 100, h: 30 }
    const page = { width: 300, height: 2000 }
    // RIGHT: 40 + 100 + 8 = 148 → +240 = 388 > 300 (overflow)
    // LEFT:  40 - 240 - 8 = -208 < 0 (overflow)
    // BELOW: x = 40 (40 + 240 = 280 <= 300), y = 100 + 30 + 8 = 138
    expect(placeBeside(bbox, NOTE, page)).toEqual({ x: 40, y: 138 })
  })

  it('goes ABOVE when right/left/below all overflow but there is room above', () => {
    // Wide box: only ABOVE has vertical room because BELOW would run past the
    // short page height, and both sides overflow horizontally.
    const bbox = { x: 20, y: 900, w: 260, h: 30 }
    const page = { width: 300, height: 1000 }
    // RIGHT: 20 + 260 + 8 = 288 → +240 = 528 > 300
    // LEFT:  20 - 240 - 8 = -228 < 0
    // BELOW: y = 900 + 30 + 8 = 938 → +80 = 1018 > 1000
    // ABOVE: x = 20 (20 + 240 = 260 <= 300), y = 900 - 80 - 8 = 812
    expect(placeBeside(bbox, NOTE, page)).toEqual({ x: 20, y: 812 })
  })

  it('clamps to the page in the degenerate case (box wider/taller than page)', () => {
    const bbox = { x: 50, y: 50, w: 20, h: 20 }
    const page = { width: 200, height: 100 }
    const box = { w: 240, h: 80 } // wider than the page → no candidate fits
    // Fallback BELOW clamped: x = clamp(50, [0, 200-240=-40]) = 0
    //                         y = clamp(50+20+8=78, [0, 100-80=20]) = 20
    expect(placeBeside(bbox, box, page)).toEqual({ x: 0, y: 20 })
  })

  it('honors a custom gap', () => {
    const bbox = { x: 100, y: 100, w: 40, h: 30 }
    const page = { width: 1000, height: 2000 }
    // RIGHT with gap 20: x = 100 + 40 + 20 = 160
    expect(placeBeside(bbox, NOTE, page, 20)).toEqual({ x: 160, y: 100 })
  })
})
