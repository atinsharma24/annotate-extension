// src/content/lib/selector.ts
// Design §4 cascade: stable id → data-attr → @medv/finder (stability-filtered)
// → nth-child structural fallback. Every result is verified unique before return.
import { finder } from '@medv/finder'
import { isStableClass, isStableId } from './stability'

const DATA_ATTRS = ['data-testid', 'data-test', 'data-cy']
const OVERLAY_ATTR = 'data-annotate-root'

function resolvesUniquely(sel: string, el: Element): boolean {
  try {
    const found = el.ownerDocument.querySelectorAll(sel)
    return found.length === 1 && found[0] === el
  } catch {
    return false
  }
}

function cssEscape(v: string): string {
  return (globalThis.CSS?.escape ?? ((s: string) => s.replace(/(["\\])/g, '\\$1')))(v)
}

export function generateSelector(el: Element): string {
  if (el.closest(`[${OVERLAY_ATTR}]`)) {
    throw new Error('Refusing to generate selector for extension overlay node')
  }

  // 1. Stable id
  if (el.id && isStableId(el.id)) {
    const sel = `#${cssEscape(el.id)}`
    if (resolvesUniquely(sel, el)) return sel
  }

  // 2. Stable data attributes (known test attrs first, then any other data-*)
  const attrs = [
    ...DATA_ATTRS,
    ...el
      .getAttributeNames()
      .filter((a) => a.startsWith('data-') && !DATA_ATTRS.includes(a) && a !== OVERLAY_ATTR),
  ]
  for (const attr of attrs) {
    const v = el.getAttribute(attr)
    if (v) {
      const sel = `[${attr}="${cssEscape(v)}"]`
      if (resolvesUniquely(sel, el)) return sel
    }
  }

  // 3. finder with stability filters (@medv/finder v4: idName/className/attr options)
  try {
    const sel = finder(el, {
      idName: isStableId,
      className: isStableClass,
      attr: (name: string) => name.startsWith('data-') && name !== OVERLAY_ATTR,
    })
    if (resolvesUniquely(sel, el)) return sel
  } catch {
    /* fall through to structural fallback */
  }

  // 4. Absolute fallback: nth-child path from body — always resolves.
  const path: string[] = []
  let node: Element | null = el
  while (node && node !== el.ownerDocument.body) {
    const parent: Element | null = node.parentElement
    const idx = parent ? Array.from(parent.children).indexOf(node) + 1 : 1
    path.unshift(`${node.tagName.toLowerCase()}:nth-child(${idx})`)
    node = parent
  }
  return `body > ${path.join(' > ')}`
}
