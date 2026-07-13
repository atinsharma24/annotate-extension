// Shadow DOM overlay host. All Annotate UI lives under one host <div> with a
// closed shadow root so page CSS/JS can't reach in (and our selector engine
// skips anything under [data-annotate-root]).
import { buildToolbar, type Mode } from './toolbar'
import { OVERLAY_CSS } from './styles'

export type { Mode }

export interface Overlay {
  mode: Mode
  /** Current draw color (hex). Default '#ff3333'. */
  color: string
  setMode(m: Mode): void
  /** Subscribe to mode changes — mode controllers wire themselves up here. */
  onModeChange(fn: (m: Mode) => void): void
  hideChrome(): void
  showChrome(): void
  readonly toolbarEl: HTMLElement
  readonly annotationLayerEl: HTMLElement // canvas strokes + pins + notes live here
  readonly chromeLayerEl: HTMLElement // toolbar, tooltips — hidden during capture
  /** The host element carrying data-annotate-root; action CustomEvents
   *  ('annotate:capture' | 'annotate:publish' | 'annotate:discard' | 'annotate:undo')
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

  const overlay: Overlay = {
    mode: 'select',
    color: '#ff3333',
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
      toolbarEl.style.display = ''
      chromeLayerEl.style.display = ''
    },
    get toolbarEl() {
      return toolbarEl
    },
    annotationLayerEl,
    chromeLayerEl,
    shadow,
    destroy() {
      host.remove()
      current = null
    },
  }

  toolbarEl = buildToolbar(overlay)
  chromeLayerEl.appendChild(toolbarEl)
  document.documentElement.appendChild(host)
  current = overlay
  return overlay
}
