// tests/unit/coords.test.ts
import { describe, it, expect } from 'vitest'
import { docToViewport, viewportToDoc, isInViewport } from '../../src/shared/coords'

describe('coords', () => {
  const scroll = { x: 0, y: 1200 }
  const vp = { width: 1440, height: 900 }

  it('converts document point to viewport point', () => {
    expect(docToViewport({ x: 100, y: 1500 }, scroll)).toEqual({ x: 100, y: 300 })
  })

  it('converts viewport point to document point', () => {
    expect(viewportToDoc({ x: 100, y: 300 }, scroll)).toEqual({ x: 100, y: 1500 })
  })

  it('detects a bbox fully inside the viewport', () => {
    expect(isInViewport({ x: 10, y: 1250, w: 50, h: 50 }, scroll, vp)).toBe(true)
  })

  it('detects a bbox above the viewport', () => {
    expect(isInViewport({ x: 10, y: 100, w: 50, h: 50 }, scroll, vp)).toBe(false)
  })

  it('treats partially visible bboxes as visible', () => {
    expect(isInViewport({ x: 10, y: 1150, w: 50, h: 100 }, scroll, vp)).toBe(true)
  })
})
