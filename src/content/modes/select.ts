// src/content/modes/select.ts
import type { PinnedElement } from '../../shared/types'
import { captureElement } from '../lib/inspect'
import { docToViewport } from '../../shared/coords'
import { INK } from '../../shared/theme'

const OVERLAY_SELECTOR = '[data-annotate-root]'

/** Hover-inspect highlight uses the info ink; pins use the accent ink so the
 *  "tool" reads distinct from red draw ink. */
const HOVER_STROKE = INK.info
const HOVER_FILL = 'var(--an-info-muted)'
const PIN_STROKE = INK.accent

/** Pointer must travel this far (px) before we retarget to a *different*
 *  deepest element — kills parent/child flicker on boundary pixels. */
export const HYSTERESIS_PX = 4

export interface SelectDeps {
  getPinned: () => PinnedElement[]
  addPinned: (e: PinnedElement) => void
  removePinned: (id: string) => void
  nextId: () => string
  annotationLayer: HTMLElement
}

interface Point {
  x: number
  y: number
}

/**
 * Element select mode: hover shows a DevTools-style highlight + tooltip, click
 * pins the element (captureElement → persistent outline + numbered badge). A
 * second click on a pinned element toggles it off; badge click also unpins.
 *
 * DOM-tree walking (v1.5): while hovering, the deepest element under the cursor
 * seeds a path array (deepest → root). Wheel-up / ArrowUp walks toward the root
 * (parent); wheel-down / ArrowDown walks back toward the deepest child. The
 * highlight, tooltip AND the pin all follow the WALKED target, not the deepest
 * one — so pinning a hard-to-hover container is a scroll away. Retargeting to a
 * new deepest element uses a 4px hysteresis (shouldRetarget) so a pixel of jitter
 * on a parent/child boundary doesn't flip the selection.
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
  private lastPointer: Point | null = null

  // --- DOM-walk state ------------------------------------------------------
  /** Deepest → root chain built from the current deepest element. */
  private path: Element[] = []
  /** Index into `path`: 0 = deepest, higher = toward the root. */
  private pathIndex = 0
  /** The deepest element the current path was built from (retarget anchor). */
  private deepestEl: Element | null = null
  /** Pointer position at the last retarget (hysteresis reference). */
  private lastRetargetPoint: Point | null = null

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

  /** Pin the currently-walked target (what the highlight is showing). */
  pinCurrent(): void {
    const target = this.currentTarget()
    if (target) this.pinElement(target)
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

  // --- hover inspect + DOM walk --------------------------------------------

  /** The element the highlight currently points at (walked target). */
  currentTarget(): Element | null {
    return this.path[this.pathIndex] ?? this.deepestEl
  }

  /** Deepest → root path from the current hover (read-only for tests). */
  get hoverPath(): Element[] {
    return this.path
  }

  /** Index into hoverPath of the walked target (0 = deepest). */
  get walkIndex(): number {
    return this.pathIndex
  }

  /**
   * Highlight + tooltip for `el`, seeding a fresh deepest→root walk path. The
   * highlight then tracks the walked target (initially `el` itself).
   */
  hover(el: Element): void {
    if (isOverlayNode(el)) {
      this.clearHover()
      this.resetWalk()
      return
    }
    this.buildPath(el)
    this.renderHighlight()
  }

  /** Walk one step toward the root (parent). No-op at the top. */
  walkUp(): void {
    if (this.pathIndex < this.path.length - 1) {
      this.pathIndex++
      this.renderHighlight()
    }
  }

  /** Walk one step back toward the deepest child. No-op at the bottom. */
  walkDown(): void {
    if (this.pathIndex > 0) {
      this.pathIndex--
      this.renderHighlight()
    }
  }

  /** Build the deepest→root chain from `el`, resetting the walk index. */
  private buildPath(el: Element): void {
    const path: Element[] = []
    let cur: Element | null = el
    // Walk up parentElement, stopping at the document root or the overlay host.
    while (cur && !isOverlayNode(cur)) {
      path.push(cur)
      cur = cur.parentElement
    }
    this.path = path
    this.pathIndex = 0
    this.deepestEl = el
  }

  private resetWalk(): void {
    this.path = []
    this.pathIndex = 0
    this.deepestEl = null
    this.lastRetargetPoint = null
  }

  /** Render the highlight box + tooltip for the walked target. */
  private renderHighlight(): void {
    this.clearHover()
    const el = this.currentTarget()
    if (!el || isOverlayNode(el)) return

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
      // Thick accent outline + a 1px white halo so it reads on any background.
      border: `2px solid ${HOVER_STROKE}`,
      boxShadow: `0 0 0 1px ${INK.haloStrong}`,
      background: HOVER_FILL,
      borderRadius: '2px',
      pointerEvents: 'none',
      zIndex: '2147483640',
    })

    const tip = document.createElement('div')
    tip.setAttribute('data-annotate-hover', '')
    tip.textContent = `${describe(el)}  ${Math.round(rect.width)} × ${Math.round(rect.height)} px`
    // Position above the element; drop below when there's no room above.
    const gap = 6
    const tipH = 22
    let tipTop = doc.y - tipH - gap
    if (tipTop < scroll.y + 2) tipTop = doc.y + rect.height + gap
    Object.assign(tip.style, {
      position: 'absolute',
      left: `${doc.x}px`,
      top: `${tipTop}px`,
      maxWidth: '90vw',
      padding: '3px 8px',
      borderRadius: 'var(--an-r-sm)',
      background: 'var(--an-bg-elevated)',
      color: 'var(--an-text-primary)',
      border: '1px solid var(--an-border-default)',
      boxShadow: 'var(--an-shadow-md)',
      font: '600 12px/1.5 var(--an-font-sans)',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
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
      border: `2px solid ${PIN_STROKE}`,
      borderRadius: '3px',
      boxShadow: `0 0 0 1px ${INK.haloSoft}`,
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
      minWidth: '20px',
      height: '20px',
      padding: '0 6px',
      border: '1.5px solid var(--an-on-accent)',
      borderRadius: 'var(--an-r-pill)',
      background: PIN_STROKE,
      color: INK.textInverse,
      font: '700 11px/17px var(--an-font-sans)',
      boxShadow: 'var(--an-shadow-sm)',
      cursor: 'pointer',
      pointerEvents: 'auto',
      zIndex: '2147483643',
      animation: 'annotate-pop var(--an-dur-enter) var(--an-ease-out) both',
    })
    badge.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.unpin(pin.id)
    })

    this.deps.annotationLayer.append(outline, badge)
  }

  // --- event wiring --------------------------------------------------------

  /**
   * Bind hover (rAF-throttled pointermove) + click (capture) + the DOM-walk
   * inputs (wheel / ArrowUp / ArrowDown) to the surface. The surface is only the
   * event target while in select mode (it's display:none / pointer-events:none
   * otherwise, per index.ts), so binding here is implicitly "select mode only".
   */
  attach(surface?: HTMLElement): void {
    // Guard BEFORE any surface reassignment: a new surface passed while already
    // attached must not rebind listeners onto the wrong element.
    if (this.attached) return
    if (surface) this.surface = surface
    if (!this.surface) return
    this.attached = true
    // Make the surface focusable so ArrowUp/ArrowDown land on it (keydown needs
    // a focused target); we focus it on hover below.
    if (this.surface.tabIndex < 0) this.surface.tabIndex = -1
    this.surface.style.outline = 'none'
    this.surface.addEventListener('pointermove', this.onPointerMove)
    this.surface.addEventListener('click', this.onClick, true)
    // passive:false so preventDefault stops the page scrolling while we walk.
    this.surface.addEventListener('wheel', this.onWheel, { passive: false })
    this.surface.addEventListener('keydown', this.onKeyDown)
  }

  detach(): void {
    if (!this.attached || !this.surface) return
    this.attached = false
    this.surface.removeEventListener('pointermove', this.onPointerMove)
    this.surface.removeEventListener('click', this.onClick, true)
    this.surface.removeEventListener('wheel', this.onWheel)
    this.surface.removeEventListener('keydown', this.onKeyDown)
    this.lastPointer = null
    this.resetWalk()
    this.clearHover()
  }

  private onPointerMove = (e: PointerEvent): void => {
    this.lastPointer = { x: e.clientX, y: e.clientY }
    // Pull keyboard focus onto the surface so Arrow keys reach onKeyDown. Cheap
    // and idempotent; only runs while the (select-mode) surface is the target.
    this.focusSurface()
    if (this.rafPending) return
    this.rafPending = true
    const run = (): void => {
      this.rafPending = false
      const p = this.lastPointer
      if (!p) return
      const candidate = pickElement(p.x, p.y)
      if (!candidate) {
        this.clearHover()
        this.resetWalk()
        return
      }
      // Hysteresis: only rebuild the path when the deepest element genuinely
      // changed AND the pointer moved far enough — kills boundary flicker.
      if (shouldRetarget(this.deepestEl, candidate, this.lastRetargetPoint, p)) {
        this.buildPath(candidate)
        this.lastRetargetPoint = p
        this.renderHighlight()
      }
      // else: same element (or within hysteresis) — keep the walked target and
      // its highlight exactly where they are.
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
    else run()
  }

  private onClick = (e: MouseEvent): void => {
    // Stop the page from acting on the click (e.g. link navigation).
    e.preventDefault()
    e.stopPropagation()
    // Pin the WALKED target; fall back to a fresh hit-test if we have no path.
    const target = this.currentTarget() ?? pickElement(e.clientX, e.clientY)
    if (target) this.pinElement(target)
  }

  private onWheel = (e: WheelEvent): void => {
    // Stop the page scrolling — the wheel drives the tree walk in select mode.
    e.preventDefault()
    if (this.path.length === 0) return
    if (e.deltaY < 0) this.walkUp() // wheel up → parent
    else if (e.deltaY > 0) this.walkDown() // wheel down → back toward deepest
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.isTypingContext(e)) return
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      this.walkUp()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      this.walkDown()
    }
  }

  /**
   * Focus the surface (best-effort) so Arrow keys reach onKeyDown for the DOM
   * tree walk. Called from onPointerMove, i.e. constantly while the pointer is
   * over the page in select mode.
   *
   * NEVER takes focus off a live text field. The pin→note cadence focuses the
   * new note's textarea the instant a pin lands, so without this guard the very
   * next mouse twitch yanked the caret out of the editor mid-sentence — and once
   * focus leaves the textarea, index.ts's window-level keydown handler starts
   * intercepting, making Escape discard the note rather than type into it. The
   * arrow-key walk still works in every case it was designed for, since no text
   * field is focused then.
   */
  private focusSurface(): void {
    const s = this.surface
    if (!s || typeof s.focus !== 'function') return
    const active = this.rootActiveElement() as HTMLElement | null
    if (active === s) return
    if (
      active &&
      (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)
    ) {
      return
    }
    try {
      s.focus({ preventScroll: true })
    } catch {
      // focus() options unsupported in some engines — ignore.
    }
  }

  /** activeElement of the surface's root (shadow root or document). */
  private rootActiveElement(): Element | null {
    const root = this.surface?.getRootNode?.()
    if (root && 'activeElement' in (root as ShadowRoot | Document)) {
      return (root as ShadowRoot | Document).activeElement
    }
    return null
  }

  /** True when a keystroke is going into a text field (page or shadow). */
  private isTypingContext(e: KeyboardEvent): boolean {
    const lt = e.target as HTMLElement | null
    if (lt && (lt.tagName === 'TEXTAREA' || lt.tagName === 'INPUT' || lt.isContentEditable)) {
      return true
    }
    const st = this.rootActiveElement() as HTMLElement | null
    return !!(st && (st.tagName === 'TEXTAREA' || st.tagName === 'INPUT' || st.isContentEditable))
  }
}

// --- helpers ---------------------------------------------------------------

/**
 * Hysteresis decision for the hover retarget. Retarget to `candidate` only when
 * it is a *different* deepest element than `current` AND the pointer has moved
 * at least HYSTERESIS_PX since the last retarget (or there's no reference yet).
 * Pure + exported so the boundary-flicker logic is unit-testable headless.
 */
export function shouldRetarget(
  current: Element | null,
  candidate: Element | null,
  lastRetargetPoint: Point | null,
  point: Point,
  threshold = HYSTERESIS_PX,
): boolean {
  if (!candidate) return false
  if (candidate === current) return false
  if (!lastRetargetPoint) return true
  const dx = point.x - lastRetargetPoint.x
  const dy = point.y - lastRetargetPoint.y
  return Math.hypot(dx, dy) >= threshold
}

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
