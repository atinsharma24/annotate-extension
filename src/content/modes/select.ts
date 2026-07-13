// src/content/modes/select.ts
import type { PinnedElement } from '../../shared/types'
import { captureElement } from '../lib/inspect'
import { docToViewport } from '../../shared/coords'

const OVERLAY_SELECTOR = '[data-annotate-root]'

export interface SelectDeps {
  getPinned: () => PinnedElement[]
  addPinned: (e: PinnedElement) => void
  removePinned: (id: string) => void
  nextId: () => string
  annotationLayer: HTMLElement
}

/**
 * Element select mode: hover shows a DevTools-style highlight + tooltip, click
 * pins the element (captureElement → persistent outline + numbered badge). A
 * second click on a pinned element toggles it off; badge click also unpins.
 *
 * Pins render at the element's DOCUMENT bbox inside the annotation layer (which
 * is absolutely positioned in document space), so they stay glued to content on
 * scroll. findPinnedAt() converts back to viewport coords for TextController.
 *
 * Everything is guarded for headless happy-dom (elementsFromPoint / rAF / focus
 * may be missing) and for the extension overlay host (never pinned/inspected —
 * generateSelector throws for overlay nodes, so the guard runs BEFORE capture).
 */
export class SelectController {
  private deps: SelectDeps
  private surface: HTMLElement | null
  /** element → pin id, for toggle-unpin on a repeat click. */
  private pins = new Map<Element, string>()
  private attached = false
  private rafPending = false
  private lastPointer: { x: number; y: number } | null = null

  constructor(deps: SelectDeps, surface?: HTMLElement) {
    this.deps = deps
    this.surface = surface ?? null
  }

  // --- pinning -------------------------------------------------------------

  /** Toggle a pin on the given element. Overlay nodes are silently ignored. */
  pinElement(el: Element): void {
    if (isOverlayNode(el)) return

    // Already pinned → toggle it off.
    const existing = this.pins.get(el)
    if (existing !== undefined) {
      this.unpin(existing)
      return
    }

    let pin: PinnedElement
    try {
      pin = captureElement(el, this.deps.nextId())
    } catch (err) {
      // Selector generation can throw for pathological nodes; never crash the
      // page over a single un-pinnable element — skip it.
      console.warn('[annotate] could not pin element', err)
      return
    }
    this.deps.addPinned(pin)
    this.pins.set(el, pin.id)
    this.renderPin(pin)
  }

  /** Remove a pin by id: from the store, the element map, and the DOM. */
  private unpin(id: string): void {
    this.deps.removePinned(id)
    for (const [el, pinId] of this.pins) {
      if (pinId === id) this.pins.delete(el)
    }
    for (const node of Array.from(
      this.deps.annotationLayer.querySelectorAll(`[data-pin-id="${cssAttrEscape(id)}"]`),
    )) {
      node.remove()
    }
  }

  // --- hover inspect -------------------------------------------------------

  /** Highlight + tooltip for the element under the cursor. */
  hover(el: Element): void {
    this.clearHover()
    if (isOverlayNode(el)) return

    const rect = el.getBoundingClientRect()
    const scroll = currentScroll()
    const doc = { x: rect.x + scroll.x, y: rect.y + scroll.y }

    const box = document.createElement('div')
    box.setAttribute('data-annotate-hover', '')
    Object.assign(box.style, {
      position: 'absolute',
      left: `${doc.x}px`,
      top: `${doc.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      boxSizing: 'border-box',
      border: '1px solid #4c9ffe',
      background: 'rgba(76, 159, 254, 0.15)',
      pointerEvents: 'none',
      zIndex: '2147483640',
    })

    const tip = document.createElement('div')
    tip.setAttribute('data-annotate-hover', '')
    tip.textContent = `${describe(el)}  ${Math.round(rect.width)}×${Math.round(rect.height)}`
    Object.assign(tip.style, {
      position: 'absolute',
      left: `${doc.x}px`,
      top: `${Math.max(doc.y - 22, 0)}px`,
      padding: '2px 6px',
      borderRadius: '3px',
      background: 'rgba(24, 24, 28, 0.94)',
      color: '#e8e8ec',
      font: "11px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
      zIndex: '2147483641',
    })

    this.deps.annotationLayer.append(box, tip)
  }

  /** Remove any hover highlight/tooltip. */
  clearHover(): void {
    for (const node of Array.from(
      this.deps.annotationLayer.querySelectorAll('[data-annotate-hover]'),
    )) {
      node.remove()
    }
  }

  // --- queries -------------------------------------------------------------

  /** Pin id whose viewport bbox contains the point, or null. TextController dep. */
  findPinnedAt(vx: number, vy: number): string | null {
    const scroll = currentScroll()
    const pins = this.deps.getPinned()
    // Iterate last-added first so the most recent pin wins on overlap.
    for (let i = pins.length - 1; i >= 0; i--) {
      const b = pins[i]!.bbox_document
      const v = docToViewport({ x: b.x, y: b.y }, scroll)
      if (vx >= v.x && vx <= v.x + b.w && vy >= v.y && vy <= v.y + b.h) {
        return pins[i]!.id
      }
    }
    return null
  }

  // --- rendering -----------------------------------------------------------

  /** Clear and re-render every pin from the store (rehydration hook). */
  renderAll(): void {
    for (const node of Array.from(
      this.deps.annotationLayer.querySelectorAll('[data-pin-id]'),
    )) {
      node.remove()
    }
    // Rebuild the element → id map from scratch so a reloaded controller can
    // toggle-unpin already-pinned elements (and dropped pins don't linger).
    this.pins.clear()
    for (const pin of this.deps.getPinned()) {
      try {
        const el = document.querySelector(pin.selector)
        if (el) this.pins.set(el, pin.id)
      } catch {
        // Stored selectors may be invalid (querySelector throws) — skip mapping
        // that pin; it still renders below, just won't toggle by element click.
      }
      this.renderPin(pin)
    }
  }

  private renderPin(pin: PinnedElement): void {
    const b = pin.bbox_document

    const outline = document.createElement('div')
    outline.setAttribute('data-pin-id', pin.id)
    Object.assign(outline.style, {
      position: 'absolute',
      left: `${b.x}px`,
      top: `${b.y}px`,
      width: `${b.w}px`,
      height: `${b.h}px`,
      boxSizing: 'border-box',
      border: '2px solid #ff3333',
      borderRadius: '2px',
      pointerEvents: 'none',
      zIndex: '2147483642',
    })

    const badge = document.createElement('button')
    badge.type = 'button'
    badge.setAttribute('data-pin-id', pin.id)
    badge.textContent = pin.id
    Object.assign(badge.style, {
      position: 'absolute',
      left: `${b.x}px`,
      top: `${b.y}px`,
      transform: 'translate(-50%, -50%)',
      minWidth: '18px',
      height: '18px',
      padding: '0 5px',
      border: 'none',
      borderRadius: '9px',
      background: '#ff3333',
      color: '#fff',
      font: "700 11px/18px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      cursor: 'pointer',
      pointerEvents: 'auto',
      zIndex: '2147483643',
    })
    badge.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.unpin(pin.id)
    })

    this.deps.annotationLayer.append(outline, badge)
  }

  // --- event wiring --------------------------------------------------------

  /** Bind hover (rAF-throttled pointermove) + click (capture) to the surface. */
  attach(surface?: HTMLElement): void {
    // Guard BEFORE any surface reassignment: a new surface passed while already
    // attached must not rebind listeners onto the wrong element.
    if (this.attached) return
    if (surface) this.surface = surface
    if (!this.surface) return
    this.attached = true
    this.surface.addEventListener('pointermove', this.onPointerMove)
    this.surface.addEventListener('click', this.onClick, true)
  }

  detach(): void {
    if (!this.attached || !this.surface) return
    this.attached = false
    this.surface.removeEventListener('pointermove', this.onPointerMove)
    this.surface.removeEventListener('click', this.onClick, true)
    this.lastPointer = null
    this.clearHover()
  }

  private onPointerMove = (e: PointerEvent): void => {
    this.lastPointer = { x: e.clientX, y: e.clientY }
    if (this.rafPending) return
    this.rafPending = true
    const run = (): void => {
      this.rafPending = false
      const p = this.lastPointer
      if (!p) return
      const el = pickElement(p.x, p.y)
      if (el) this.hover(el)
      else this.clearHover()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
    else run()
  }

  private onClick = (e: MouseEvent): void => {
    const el = pickElement(e.clientX, e.clientY)
    if (!el) return
    // Stop the page from acting on the click (e.g. link navigation).
    e.preventDefault()
    e.stopPropagation()
    this.pinElement(el)
  }
}

// --- helpers ---------------------------------------------------------------

function isOverlayNode(el: Element): boolean {
  return !!el.closest(OVERLAY_SELECTOR)
}

/** DevTools-style label: tag#id.class1.class2 */
function describe(el: Element): string {
  const tag = el.tagName.toLowerCase()
  const id = el.id ? `#${el.id}` : ''
  const classes = Array.from(el.classList)
    .map((c) => `.${c}`)
    .join('')
  return `${tag}${id}${classes}`
}

/** Topmost page element at a viewport point that is not inside the overlay. */
function pickElement(x: number, y: number): Element | null {
  const doc = document
  let candidates: Element[] = []
  if (typeof doc.elementsFromPoint === 'function') {
    candidates = doc.elementsFromPoint(x, y)
  } else if (typeof doc.elementFromPoint === 'function') {
    const one = doc.elementFromPoint(x, y)
    if (one) candidates = [one]
  } else {
    return null
  }
  for (const el of candidates) {
    if (!isOverlayNode(el)) return el
  }
  return null
}

function currentScroll(): { x: number; y: number } {
  return {
    x: typeof scrollX === 'number' && !Number.isNaN(scrollX) ? scrollX : 0,
    y: typeof scrollY === 'number' && !Number.isNaN(scrollY) ? scrollY : 0,
  }
}

/** Escape a pin id for use inside an attribute selector. */
function cssAttrEscape(v: string): string {
  return (globalThis.CSS?.escape ?? ((s: string) => s.replace(/(["\\])/g, '\\$1')))(v)
}
