// Toolbar for the Annotate overlay. Mode buttons call overlay.setMode; action
// buttons dispatch CustomEvents on the host element (content/index.ts listens
// there); color swatches store the current color on the overlay.
import type { Overlay } from './overlay'

export type Mode = 'select' | 'draw' | 'text'

export const COLORS = ['#ff3333', '#3355ff', '#22aa55', '#ffaa00'] as const

const MODES: ReadonlyArray<{ mode: Mode; label: string; title: string }> = [
  { mode: 'draw', label: '✏️', title: 'Draw' },
  { mode: 'select', label: '⌖', title: 'Select element' },
  { mode: 'text', label: '📝', title: 'Text note' },
]

const ACTIONS: ReadonlyArray<{ event: string; label: string; title: string }> = [
  { event: 'annotate:undo', label: '↩', title: 'Undo' },
  { event: 'annotate:capture', label: '📸', title: 'Capture page' },
  { event: 'annotate:publish', label: '⬆', title: 'Publish session' },
  { event: 'annotate:discard', label: '🗑', title: 'Discard session' },
]

export function buildToolbar(overlay: Overlay): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'annotate-toolbar'
  bar.dataset['mode'] = overlay.mode

  // Mode toggles
  for (const { mode, label, title } of MODES) {
    const btn = makeButton(label, title)
    btn.dataset['mode'] = mode
    btn.addEventListener('click', () => overlay.setMode(mode))
    bar.appendChild(btn)
  }

  // Color swatches (visible only in draw mode via CSS on [data-mode])
  const swatches = document.createElement('div')
  swatches.className = 'annotate-swatches'
  for (const color of COLORS) {
    const swatch = makeButton('', `Color ${color}`)
    swatch.className = 'annotate-swatch'
    swatch.dataset['color'] = color
    swatch.style.background = color
    swatch.setAttribute('aria-pressed', String(color === overlay.color))
    swatch.addEventListener('click', () => {
      overlay.color = color
      for (const el of swatches.querySelectorAll('.annotate-swatch')) {
        el.setAttribute('aria-pressed', String(el === swatch))
      }
    })
    swatches.appendChild(swatch)
  }
  bar.appendChild(swatches)

  bar.appendChild(separator())

  // Action buttons — dispatch CustomEvents on the host element
  for (const { event, label, title } of ACTIONS) {
    const btn = makeButton(label, title)
    btn.dataset['action'] = event
    btn.addEventListener('click', () => {
      overlay.hostEl.dispatchEvent(new CustomEvent(event))
    })
    bar.appendChild(btn)
  }

  // Status / annotation counter — later tasks update `.annotate-status`
  const status = document.createElement('span')
  status.className = 'annotate-status'
  bar.appendChild(status)

  return bar
}

function makeButton(label: string, title: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = label
  btn.title = title
  btn.setAttribute('aria-label', title)
  return btn
}

function separator(): HTMLElement {
  const sep = document.createElement('div')
  sep.className = 'annotate-sep'
  return sep
}
