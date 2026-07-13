// Shadow DOM overlay host. All Annotate UI lives under one host <div> with a
// closed shadow root so page CSS/JS can't reach in (and our selector engine
// skips anything under [data-annotate-root]).
import { buildToolbar, type Mode } from './toolbar'
import { OVERLAY_CSS } from './styles'

export type { Mode }

import type { DrawTool } from '../shared/types'
export type { DrawTool }

export interface Overlay {
  mode: Mode
  /** Current draw color (hex). Default '#ff3333'. */
  color: string
  /** Active shape tool (draw mode). Default 'rect'. Kept in sync by the
   *  toolbar's tool-button click handler; also settable by integration. */
  tool: DrawTool
  /** True while the chrome is collapsed to the bottom-right dot. */
  minimized: boolean
  setMode(m: Mode): void
  /** Subscribe to mode changes — mode controllers wire themselves up here. */
  onModeChange(fn: (m: Mode) => void): void
  hideChrome(): void
  showChrome(): void
  /** Collapse the chrome (toolbar) to a 36px dot, or restore it. Never touches
   *  the annotation layer — drawings/pins stay visible while minimized. */
  setMinimized(v: boolean): void
  /** Set the text shown inside the minimized dot (e.g. the page count). */
  setDotLabel(s: string): void
  /** Show a transient pill below the toolbar (or anchored to the dot when
   *  minimized). Auto-removes after `ms`. A new call replaces the current one. */
  toast(msg: string, ms?: number): void
  /** Show the dismissible first-run hint strip under the toolbar. */
  showHint(): void
  readonly toolbarEl: HTMLElement
  readonly annotationLayerEl: HTMLElement // canvas strokes + pins + notes live here
  readonly chromeLayerEl: HTMLElement // toolbar, tooltips — hidden during capture
  /** The host element carrying data-annotate-root; action CustomEvents
   *  ('annotate:capture' | 'annotate:publish' | 'annotate:discard' | 'annotate:undo'
   *  | 'annotate:panel' | 'annotate:minimize' | 'annotate:restore' | 'annotate:tool')
   *  are dispatched on it. */
  readonly hostEl: HTMLElement
  readonly shadow: ShadowRoot
  destroy(): void
}

let current: Overlay | null = null

export function mountOverlay(): Overlay {
  if (current) return current

  const host = document.createElement('div')
  host.setAttribute('data-annotate-root', '')
  const shadow = host.attachShadow({ mode: 'closed' })

  const style = document.createElement('style')
  style.textContent = OVERLAY_CSS
  shadow.appendChild(style)

  const annotationLayerEl = document.createElement('div')
  annotationLayerEl.className = 'annotation-layer'
  const chromeLayerEl = document.createElement('div')
  chromeLayerEl.className = 'chrome-layer'
  shadow.append(annotationLayerEl, chromeLayerEl)

  const modeListeners: Array<(m: Mode) => void> = []
  let toolbarEl: HTMLElement

  // Minimized dot — hidden until setMinimized(true). Lives in the chrome layer.
  const dot = document.createElement('button')
  dot.type = 'button'
  dot.className = 'annotate-dot'
  dot.dataset['tip'] = 'Resume Annotate'
  dot.setAttribute('aria-label', 'Resume Annotate')
  dot.style.display = 'none'

  // Transient toast + first-run hint state (created lazily).
  let toastEl: HTMLElement | null = null
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let hintEl: HTMLElement | null = null

  const overlay: Overlay = {
    mode: 'browse',
    color: '#ff3333',
    tool: 'rect',
    minimized: false,
    hostEl: host,
    setMode(m) {
      if (overlay.mode === m) return
      overlay.mode = m
      toolbarEl.dataset['mode'] = m
      for (const fn of modeListeners) fn(m)
    },
    onModeChange(fn) {
      modeListeners.push(fn)
    },
    hideChrome() {
      toolbarEl.style.display = 'none'
      chromeLayerEl.style.display = 'none'
    },
    showChrome() {
      // Respect the minimized state: the chrome layer comes back (dot included),
      // but the toolbar stays collapsed until the user restores it.
      toolbarEl.style.display = overlay.minimized ? 'none' : ''
      chromeLayerEl.style.display = ''
    },
    setMinimized(v) {
      overlay.minimized = v
      // Only the chrome collapses; the annotation layer is untouched.
      toolbarEl.style.display = v ? 'none' : ''
      dot.style.display = v ? '' : 'none'
      if (toastEl) toastEl.classList.toggle('annotate-toast-min', v)
    },
    setDotLabel(s) {
      dot.textContent = s
    },
    toast(msg, ms = 2500) {
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      if (toastEl) {
        toastEl.remove()
        toastEl = null
      }
      const el = document.createElement('div')
      el.className = 'annotate-toast'
      if (overlay.minimized) el.classList.add('annotate-toast-min')
      el.textContent = msg
      chromeLayerEl.appendChild(el)
      toastEl = el
      toastTimer = setTimeout(() => {
        el.remove()
        if (toastEl === el) toastEl = null
        toastTimer = null
      }, ms)
    },
    showHint() {
      if (hintEl) return
      const el = document.createElement('div')
      el.className = 'annotate-hint'
      const text = document.createElement('span')
      text.className = 'annotate-hint-text'
      text.textContent =
        '1 Pick a tool to annotate · 2 Browse & annotate across pages · 3 Publish once — snapshots are automatic'
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'annotate-hint-close'
      close.textContent = '×'
      close.dataset['tip'] = 'Dismiss'
      close.setAttribute('aria-label', 'Dismiss')
      close.addEventListener('click', () => {
        el.remove()
        hintEl = null
      })
      el.append(text, close)
      chromeLayerEl.appendChild(el)
      hintEl = el
    },
    get toolbarEl() {
      return toolbarEl
    },
    annotationLayerEl,
    chromeLayerEl,
    shadow,
    destroy() {
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      host.remove()
      current = null
    },
  }

  dot.addEventListener('click', () => {
    overlay.setMinimized(false)
    host.dispatchEvent(new CustomEvent('annotate:restore'))
  })

  toolbarEl = buildToolbar(overlay)
  chromeLayerEl.append(toolbarEl, dot)
  document.documentElement.appendChild(host)
  current = overlay
  return overlay
}
