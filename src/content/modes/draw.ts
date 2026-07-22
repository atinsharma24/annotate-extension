// src/content/modes/draw.ts
import type { BBox, Drawing, DrawTool } from '../../shared/types'
import { viewportToDoc } from '../../shared/coords'
import { DRAW_DEFAULT_COLOR, HIGHLIGHT_FILL, INK } from '../../shared/theme'

// Re-exported for consumers that import the tool union from the draw module.
export type { DrawTool } from '../../shared/types'

export interface DrawDeps {
  getDrawings(): Drawing[]
  addDrawing(d: Drawing): void
  removeLast(): Drawing | undefined
  nextId(): string
  canvas: HTMLCanvasElement
  /** Persist a drawing whose points changed (e.g. after a drag-move). Optional
   * so older callers/tests can construct without it. */
  updateDrawing?(d: Drawing): void
  /** Remove a specific drawing by id (used by deleteSelected). Optional. */
  removeDrawing?(id: string): void
}

type SelectionListener = (id: string | null, docBbox: BBox | null) => void

const DEFAULT_COLOR = DRAW_DEFAULT_COLOR
const LINE_WIDTH = 3
const ARROWHEAD_LENGTH = 14
const ARROWHEAD_ANGLE = Math.PI / 6 // ~30° off the shaft
const HIT_SLOP = 6
const SELECTION_COLOR = INK.selection

/** Tools that record exactly two points [start, end]; pen is the polyline. */
function isTwoPoint(tool: DrawTool): boolean {
  return tool !== 'pen'
}

/**
 * Draw mode controller. v1.1 is shapes-first: the default tool is `rect` and
 * `rect`/`ellipse`/`arrow`/`highlight` record exactly `[start, end]` while
 * `pen` stays a freehand polyline. Points accumulate in viewport coords during
 * a stroke and convert to DOCUMENT coords at record time (design §2), so
 * drawings stay glued to page content on scroll. The controller also owns
 * selection + drag-move: pointerDown first hit-tests; a hit selects and drags
 * the drawing (persisted via updateDrawing on pointerUp), a miss clears the
 * selection and starts a new drawing.
 */
export class DrawController {
  private deps: DrawDeps
  private tool: DrawTool = 'rect'
  private color = DEFAULT_COLOR
  private stroke: [number, number][] | null = null // viewport coords, in-progress
  private attached = false
  private rafPending = false
  private _selectedId: string | null = null
  private selectionListeners: SelectionListener[] = []
  private drag: { id: string; lastVx: number; lastVy: number; moved: boolean } | null = null

  constructor(deps: DrawDeps) {
    this.deps = deps
  }

  setTool(tool: DrawTool): void {
    this.tool = tool
  }

  setColor(color: string): void {
    this.color = color
  }

  get selectedId(): string | null {
    return this._selectedId
  }

  onSelectionChange(cb: SelectionListener): void {
    this.selectionListeners.push(cb)
  }

  private emitSelection(): void {
    const bbox = this._selectedId ? this.docBboxOf(this._selectedId) : null
    for (const cb of this.selectionListeners) cb(this._selectedId, bbox)
  }

  /** Select a drawing by id (or clear with null) and notify listeners. */
  select(id: string | null): void {
    this._selectedId = id
    this.emitSelection()
    this.renderAll()
  }

  private findDrawing(id: string): Drawing | undefined {
    return this.deps.getDrawings().find((d) => d.id === id)
  }

  private docBboxOf(id: string): BBox | null {
    const d = this.findDrawing(id)
    return d ? bboxOfPoints(d.points) : null
  }

  /** Topmost drawing whose bbox (shapes, ±6px) or stroke (pen, ±6px) contains
   * the given VIEWPORT point, or null. */
  hitTest(vx: number, vy: number): string | null {
    const scroll = currentScroll()
    const p = viewportToDoc({ x: vx, y: vy }, scroll)
    const drawings = this.deps.getDrawings()
    for (let i = drawings.length - 1; i >= 0; i--) {
      const d = drawings[i]!
      if (d.type === 'pen') {
        if (pointNearPolyline(p.x, p.y, d.points, HIT_SLOP)) return d.id
      } else {
        const b = bboxOfPoints(d.points)
        if (
          p.x >= b.x - HIT_SLOP && p.x <= b.x + b.w + HIT_SLOP &&
          p.y >= b.y - HIT_SLOP && p.y <= b.y + b.h + HIT_SLOP
        ) return d.id
      }
    }
    return null
  }

  /** Shift the selected drawing by a document-space delta. */
  moveSelected(dxDoc: number, dyDoc: number): void {
    if (!this._selectedId) return
    const d = this.findDrawing(this._selectedId)
    if (!d) return
    d.points = d.points.map(([x, y]): [number, number] => [x + dxDoc, y + dyDoc])
    this.emitSelection()
    this.renderAll()
  }

  /** Delete the selected drawing. Prefers the removeDrawing dep; without it,
   * falls back to removeLast ONLY when the selection is the last drawing. */
  deleteSelected(): void {
    const id = this._selectedId
    if (!id) return
    if (this.deps.removeDrawing) {
      this.deps.removeDrawing(id)
      this.select(null)
      return
    }
    const drawings = this.deps.getDrawings()
    if (drawings.length && drawings[drawings.length - 1]!.id === id) {
      this.deps.removeLast()
      this.select(null)
    }
    // else: no dep and not last → no-op
  }

  pointerDown(vx: number, vy: number): void {
    const hit = this.hitTest(vx, vy)
    if (hit) {
      // Select + begin drag-move; drawing is suppressed for this gesture.
      this.stroke = null
      this.drag = { id: hit, lastVx: vx, lastVy: vy, moved: false }
      if (this._selectedId !== hit) this.select(hit)
      return
    }
    // Miss: clear any selection and start a new drawing.
    if (this._selectedId !== null) this.select(null)
    this.drag = null
    this.stroke = [[vx, vy]]
  }

  pointerMove(vx: number, vy: number): void {
    if (this.drag) {
      // scroll is constant during a drag, so viewport delta == document delta
      const dx = vx - this.drag.lastVx
      const dy = vy - this.drag.lastVy
      this.drag.lastVx = vx
      this.drag.lastVy = vy
      if (dx !== 0 || dy !== 0) {
        this.drag.moved = true
        this.moveSelected(dx, dy)
      }
      return
    }
    if (!this.stroke) return // move without down is a no-op
    if (isTwoPoint(this.tool)) {
      // two-point shapes keep only [first, latest]
      this.stroke.length = 1
      this.stroke.push([vx, vy])
    } else {
      this.stroke.push([vx, vy])
    }
    this.renderAll()
  }

  pointerUp(): void {
    if (this.drag) {
      const drag = this.drag
      this.drag = null
      if (drag.moved) {
        const d = this.findDrawing(drag.id)
        if (d) this.deps.updateDrawing?.(d)
      }
      this.renderAll()
      return
    }
    const stroke = this.stroke
    this.stroke = null
    if (!stroke || stroke.length < 2) {
      // v1: require ≥2 points — a down+up with no move records nothing
      this.renderAll()
      return
    }
    const scroll = currentScroll()
    const points = stroke.map(([x, y]): [number, number] => {
      const p = viewportToDoc({ x, y }, scroll)
      return [p.x, p.y]
    })
    this.deps.addDrawing({
      id: this.deps.nextId(),
      type: this.tool,
      color: this.color,
      points,
    })
    this.renderAll()
  }

  undo(): void {
    this.deps.removeLast()
    this.renderAll()
  }

  /** Redraw every recorded drawing (plus the in-progress one) onto the canvas,
   * translated by the given (or current) scroll offset. */
  renderAll(scroll: { x: number; y: number } = currentScroll()): void {
    // 2d context may be null (e.g. under happy-dom) — model logic must still work.
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = this.deps.canvas.getContext('2d')
    } catch {
      ctx = null
    }
    if (!ctx) return
    try {
      const { canvas } = this.deps
      const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr)
      ctx.lineWidth = LINE_WIDTH
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const d of this.deps.getDrawings()) {
        // document coords → viewport coords for the fixed canvas
        this.drawShape(ctx, d.type, d.color, d.points.map(
          ([x, y]): [number, number] => [x - scroll.x, y - scroll.y]))
      }
      if (this.stroke && this.stroke.length >= 2) {
        this.drawShape(ctx, this.tool, this.color, this.stroke)
      }
      this.drawSelection(ctx, scroll)
    } catch {
      // rendering failures must never break recording
    }
  }

  /** Bind pointer events + scroll redraw to the canvas for real usage. */
  attach(): void {
    if (this.attached) return
    this.attached = true
    const { canvas } = this.deps
    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.onPointerUp)
    window.addEventListener('scroll', this.onScroll, { passive: true })
    this.renderAll()
  }

  detach(): void {
    if (!this.attached) return
    this.attached = false
    const { canvas } = this.deps
    canvas.removeEventListener('pointerdown', this.onPointerDown)
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointercancel', this.onPointerUp)
    window.removeEventListener('scroll', this.onScroll)
    this.stroke = null
    this.drag = null
  }

  private onPointerDown = (e: PointerEvent): void => {
    e.preventDefault()
    this.deps.canvas.setPointerCapture?.(e.pointerId)
    this.pointerDown(e.clientX, e.clientY)
  }

  private onPointerMove = (e: PointerEvent): void => {
    this.pointerMove(e.clientX, e.clientY)
  }

  private onPointerUp = (): void => {
    this.pointerUp()
  }

  private onScroll = (): void => {
    // rAF-throttle the scroll redraw
    if (this.rafPending) return
    this.rafPending = true
    requestAnimationFrame(() => {
      this.rafPending = false
      this.renderAll()
    })
  }

  /** Dispatch to the renderer for a drawing type. Points are viewport coords. */
  private drawShape(
    ctx: CanvasRenderingContext2D,
    type: DrawTool,
    color: string,
    points: [number, number][],
  ): void {
    if (points.length < 2) return
    switch (type) {
      case 'rect':
        this.drawRect(ctx, color, points[0]!, points[points.length - 1]!)
        return
      case 'ellipse':
        this.drawEllipse(ctx, color, points[0]!, points[points.length - 1]!)
        return
      case 'highlight':
        this.drawHighlight(ctx, points[0]!, points[points.length - 1]!)
        return
      default:
        this.drawStroke(ctx, type, color, points)
    }
  }

  private drawRect(
    ctx: CanvasRenderingContext2D,
    color: string,
    a: [number, number],
    b: [number, number],
  ): void {
    const r = rectOf(a, b)
    ctx.strokeStyle = color
    ctx.strokeRect(r.x, r.y, r.w, r.h)
  }

  private drawEllipse(
    ctx: CanvasRenderingContext2D,
    color: string,
    a: [number, number],
    b: [number, number],
  ): void {
    const r = rectOf(a, b)
    ctx.strokeStyle = color
    ctx.beginPath()
    ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2)
    ctx.stroke()
  }

  private drawHighlight(
    ctx: CanvasRenderingContext2D,
    a: [number, number],
    b: [number, number],
  ): void {
    const r = rectOf(a, b)
    ctx.fillStyle = HIGHLIGHT_FILL
    ctx.fillRect(r.x, r.y, r.w, r.h)
  }

  private drawStroke(
    ctx: CanvasRenderingContext2D,
    type: DrawTool,
    color: string,
    points: [number, number][],
  ): void {
    if (points.length < 2) return
    ctx.strokeStyle = color
    ctx.beginPath()
    const [first, ...rest] = points as [[number, number], ...[number, number][]]
    ctx.moveTo(first[0], first[1])
    for (const [x, y] of rest) ctx.lineTo(x, y)
    ctx.stroke()
    if (type === 'arrow') {
      const tail = points[0]!
      const tip = points[points.length - 1]!
      this.drawArrowhead(ctx, tail, tip)
    }
  }

  /** Arrowhead: two short lines at ~30° off the shaft end. */
  private drawArrowhead(
    ctx: CanvasRenderingContext2D,
    tail: [number, number],
    tip: [number, number],
  ): void {
    const angle = Math.atan2(tip[1] - tail[1], tip[0] - tail[0])
    ctx.beginPath()
    for (const side of [-1, 1]) {
      const a = angle + Math.PI + side * ARROWHEAD_ANGLE
      ctx.moveTo(tip[0], tip[1])
      ctx.lineTo(tip[0] + ARROWHEAD_LENGTH * Math.cos(a), tip[1] + ARROWHEAD_LENGTH * Math.sin(a))
    }
    ctx.stroke()
  }

  /** Dashed outline around the current selection (viewport coords). */
  private drawSelection(
    ctx: CanvasRenderingContext2D,
    scroll: { x: number; y: number },
  ): void {
    if (!this._selectedId) return
    const d = this.findDrawing(this._selectedId)
    if (!d) return
    const b = bboxOfPoints(d.points)
    const pad = 4
    ctx.save()
    ctx.strokeStyle = SELECTION_COLOR
    ctx.lineWidth = 1
    ctx.setLineDash([6, 4])
    ctx.strokeRect(
      b.x - scroll.x - pad,
      b.y - scroll.y - pad,
      b.w + pad * 2,
      b.h + pad * 2,
    )
    ctx.restore()
  }
}

function rectOf(a: [number, number], b: [number, number]): BBox {
  const x = Math.min(a[0], b[0])
  const y = Math.min(a[1], b[1])
  return { x, y, w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) }
}

function bboxOfPoints(points: [number, number][]): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/** True when (px,py) is within `slop` of any segment of the polyline. */
function pointNearPolyline(
  px: number,
  py: number,
  points: [number, number][],
  slop: number,
): boolean {
  for (let i = 0; i < points.length - 1; i++) {
    if (distToSegment(px, py, points[i]!, points[i + 1]!) <= slop) return true
  }
  if (points.length === 1) {
    const [x, y] = points[0]!
    return Math.hypot(px - x, py - y) <= slop
  }
  return false
}

function distToSegment(
  px: number,
  py: number,
  a: [number, number],
  b: [number, number],
): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 === 0) return Math.hypot(px - a[0], py - a[1])
  let t = ((px - a[0]) * dx + (py - a[1]) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy))
}

function currentScroll(): { x: number; y: number } {
  return {
    x: typeof scrollX === 'number' && !Number.isNaN(scrollX) ? scrollX : 0,
    y: typeof scrollY === 'number' && !Number.isNaN(scrollY) ? scrollY : 0,
  }
}
