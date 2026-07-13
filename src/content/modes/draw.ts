// src/content/modes/draw.ts
import type { Drawing } from '../../shared/types'
import { viewportToDoc } from '../../shared/coords'

export type DrawTool = 'pen' | 'arrow'

export interface DrawDeps {
  getDrawings(): Drawing[]
  addDrawing(d: Drawing): void
  removeLast(): Drawing | undefined
  nextId(): string
  canvas: HTMLCanvasElement
}

const DEFAULT_COLOR = '#ff3333'
const LINE_WIDTH = 3
const ARROWHEAD_LENGTH = 14
const ARROWHEAD_ANGLE = Math.PI / 6 // ~30° off the shaft

/**
 * Draw mode controller: pen (freehand polyline) and arrow (two-point line
 * with arrowhead). Points accumulate in viewport coords during a stroke and
 * are converted to DOCUMENT coords at record time (design §2), so strokes
 * stay glued to page content when the user scrolls. The fixed-position
 * canvas is redrawn on scroll (rAF-throttled) translated by current scroll.
 */
export class DrawController {
  private deps: DrawDeps
  private tool: DrawTool = 'pen'
  private color = DEFAULT_COLOR
  private stroke: [number, number][] | null = null // viewport coords, in-progress
  private attached = false
  private rafPending = false

  constructor(deps: DrawDeps) {
    this.deps = deps
  }

  setTool(tool: DrawTool): void {
    this.tool = tool
  }

  setColor(color: string): void {
    this.color = color
  }

  pointerDown(vx: number, vy: number): void {
    this.stroke = [[vx, vy]]
  }

  pointerMove(vx: number, vy: number): void {
    if (!this.stroke) return // move without down is a no-op
    if (this.tool === 'arrow') {
      // arrows keep only [first, latest]
      this.stroke.length = 1
      this.stroke.push([vx, vy])
    } else {
      this.stroke.push([vx, vy])
    }
    this.renderAll()
  }

  pointerUp(): void {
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

  /** Redraw every recorded stroke (plus the in-progress one) onto the canvas,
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
        this.drawStroke(ctx, d.type, d.color, d.points.map(
          ([x, y]): [number, number] => [x - scroll.x, y - scroll.y]))
      }
      if (this.stroke && this.stroke.length >= 2) {
        this.drawStroke(ctx, this.tool, this.color, this.stroke)
      }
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

  private drawStroke(
    ctx: CanvasRenderingContext2D,
    type: Drawing['type'],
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
}

function currentScroll(): { x: number; y: number } {
  return {
    x: typeof scrollX === 'number' && !Number.isNaN(scrollX) ? scrollX : 0,
    y: typeof scrollY === 'number' && !Number.isNaN(scrollY) ? scrollY : 0,
  }
}
