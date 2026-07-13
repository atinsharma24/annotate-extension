// src/shared/coords.ts
import type { BBox } from './types'

export interface Point { x: number; y: number }
export interface Scroll { x: number; y: number }
export interface Viewport { width: number; height: number }

export const docToViewport = (p: Point, s: Scroll): Point => ({ x: p.x - s.x, y: p.y - s.y })
export const viewportToDoc = (p: Point, s: Scroll): Point => ({ x: p.x + s.x, y: p.y + s.y })

export function isInViewport(b: BBox, s: Scroll, vp: Viewport): boolean {
  return b.x + b.w > s.x && b.x < s.x + vp.width && b.y + b.h > s.y && b.y < s.y + vp.height
}
