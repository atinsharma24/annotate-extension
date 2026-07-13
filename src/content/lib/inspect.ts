// src/content/lib/inspect.ts
import type { PinnedElement, BBox } from '../../shared/types'
import { generateSelector } from './selector'

const CURATED = ['display', 'position', 'width', 'height', 'margin', 'padding',
  'font-size', 'font-weight', 'color', 'background-color', 'z-index', 'overflow',
  'flex', 'flex-grow', 'flex-shrink', 'flex-basis'] as const

const PARENT_LAYOUT = ['display', 'flex-direction', 'grid-template-columns',
  'gap', 'align-items', 'justify-content'] as const

function pick(el: Element, props: readonly string[]): Record<string, string> {
  const cs = getComputedStyle(el)
  const out: Record<string, string> = {}
  for (const p of props) out[p] = cs.getPropertyValue(p)
  return out
}

export function captureElement(el: Element, id: string): PinnedElement {
  const r = el.getBoundingClientRect()
  const bboxViewport: BBox = { x: r.x, y: r.y, w: r.width, h: r.height }
  const bboxDocument: BBox = { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }
  return {
    id,
    selector: generateSelector(el),
    tag: el.tagName.toLowerCase(),
    element_id: el.id || null,
    classes: Array.from(el.classList),
    bbox_viewport: bboxViewport,
    bbox_document: bboxDocument,
    text_excerpt: ((el as HTMLElement).innerText ?? el.textContent ?? '').trim().slice(0, 120),
    computed_css: pick(el, CURATED),
    parent_layout: el.parentElement ? pick(el.parentElement, PARENT_LAYOUT) : {},
  }
}
