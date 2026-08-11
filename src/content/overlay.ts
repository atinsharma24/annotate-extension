// Shadow DOM overlay host. All Annotate UI lives under one host <div> with a
// closed shadow root so page CSS/JS can't reach in (and our selector engine
// skips anything under [data-annotate-root]).
import { buildToolbar, type Mode } from './toolbar'
import { OVERLAY_CSS } from './styles'
import { icon, iconEl } from './icons'
import { resolveTheme, prefersDark, DRAW_DEFAULT_COLOR, type ThemePref } from '../shared/theme'

export type { Mode }

import type { DrawTool } from '../shared/types'
export type { DrawTool }

export interface Overlay {
  mode: Mode
  /** Current draw color (hex). Default DRAW_DEFAULT_COLOR. */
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
  /** Apply a theme preference (system|light|dark) to the shadow host. When
   *  'system', it tracks the OS color-scheme live. */
  setTheme(pref: ThemePref): void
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
  // Seed the theme before first paint (system-resolved); index.ts refines this
  // from the saved preference once config loads.
  host.dataset['theme'] = resolveTheme('system', prefersDark())
  const shadow = host.attachShadow({ mode: 'closed' })

  // Theme runtime: track the OS scheme only while the preference is 'system'.
  let themePref: ThemePref = 'system'
  let mql: MediaQueryList | null = null
  const onSchemeChange = (): void => {
    host.dataset['theme'] = resolveTheme(themePref, prefersDark())
  }
  const bindSchemeListener = (): void => {
    if (mql) {
      mql.removeEventListener?.('change', onSchemeChange)
      mql = null
    }
    if (themePref !== 'system') return
    try {
      mql = matchMedia('(prefers-color-scheme: dark)')
      mql.addEventListener?.('change', onSchemeChange)
    } catch {
      mql = null
    }
  }
  bindSchemeListener()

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

  // Minimized dot → gradient brand FAB. Hidden until setMinimized(true).
  const dot = document.createElement('button')
  dot.type = 'button'
  dot.className = 'annotate-dot'
  dot.dataset['tip'] = 'Resume Annotate'
  dot.setAttribute('aria-label', 'Resume Annotate')
  dot.style.display = 'none'
  dot.innerHTML = icon('brand', { size: 24 })
  const dotCount = document.createElement('span')
  dotCount.className = 'annotate-dot-count'
  dot.appendChild(dotCount)

  // Transient toast + first-run hint state (created lazily).
  let toastEl: HTMLElement | null = null
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let hintEl: HTMLElement | null = null

  const overlay: Overlay = {
    mode: 'browse',
    color: DRAW_DEFAULT_COLOR,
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
      // visibility, not display: display:none would cancel + restart the
      // toolbar's CSS entrance animation (annotate-rise) every time a silent
      // auto-capture hides/shows it, making a background save look like a UI
      // reload. visibility:hidden still keeps it out of captureVisibleTab's
      // screenshot and out of hit-testing, without touching the render tree.
      toolbarEl.style.visibility = 'hidden'
      chromeLayerEl.style.visibility = 'hidden'
    },
    showChrome() {
      // INVARIANT: minimize owns `display`, capture-hide owns `visibility`. Each
      // writes ONLY its own property, so the two compose without either clobbering
      // the other — a minimized toolbar is already display:none and stays hidden
      // no matter what we do here.
      // Do NOT reintroduce a `minimized ? 'hidden' : ''` conditional: that leaves
      // visibility:hidden stuck on the toolbar after a capture that fired while
      // minimized, and setMinimized() only restores `display` — so clicking the
      // dot to restore would reveal nothing at all.
      toolbarEl.style.visibility = ''
      chromeLayerEl.style.visibility = ''
    },
    setMinimized(v) {
      overlay.minimized = v
      // Only the chrome collapses; the annotation layer is untouched. Uses
      // `display` per the invariant documented in showChrome().
      toolbarEl.style.display = v ? 'none' : ''
      dot.style.display = v ? '' : 'none'
      if (toastEl) toastEl.classList.toggle('annotate-toast-min', v)
    },
    setDotLabel(s) {
      dotCount.textContent = s
    },
    setTheme(pref) {
      themePref = pref
      host.dataset['theme'] = resolveTheme(pref, prefersDark())
      bindSchemeListener()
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
      // Leading brand mark, then the message as a bare text node so
      // el.textContent stays exactly the message.
      el.append(iconEl('brand', { size: 16 }), document.createTextNode(msg))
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

      const steps = document.createElement('div')
      steps.className = 'annotate-hint-steps'
      const STEP_TEXT = [
        'Pick a tool to annotate',
        'Browse & annotate across pages',
        'Publish once — snapshots are automatic',
      ]
      STEP_TEXT.forEach((t, i) => {
        const step = document.createElement('div')
        step.className = 'annotate-hint-step'
        const num = document.createElement('span')
        num.className = 'annotate-hint-num'
        num.textContent = String(i + 1)
        const label = document.createElement('span')
        label.textContent = t
        step.append(num, label)
        steps.appendChild(step)
      })

      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'annotate-hint-close'
      close.innerHTML = icon('x', { size: 14 })
      close.dataset['tip'] = 'Dismiss'
      close.setAttribute('aria-label', 'Dismiss')
      close.addEventListener('click', () => {
        el.remove()
        hintEl = null
      })
      el.append(steps, close)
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
      if (mql) {
        mql.removeEventListener?.('change', onSchemeChange)
        mql = null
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
