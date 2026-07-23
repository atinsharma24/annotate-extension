// Toolbar for the Annotate overlay. Mode buttons call overlay.setMode; action
// buttons dispatch CustomEvents on the host element (content/index.ts listens
// there); color swatches store the current color on the overlay; shape-tool
// buttons (draw mode) set overlay.tool and dispatch annotate:tool. The theme
// toggle dispatches annotate:theme (handled in index.ts).
import type { Overlay, DrawTool } from './overlay'
import { icon, iconEl, type IconName } from './icons'
import { DRAW_COLORS } from '../shared/theme'

export type Mode = 'browse' | 'select' | 'draw' | 'text'

/** Draw ink swatches (value + label), sourced from the shared token set. */
export const COLORS = DRAW_COLORS.map((c) => c.value)

const COLOR_TIPS: Record<string, string> = Object.fromEntries(
  DRAW_COLORS.map((c) => [c.value, c.name]),
)

const MODES: ReadonlyArray<{ mode: Mode; icon: IconName; tip: string }> = [
  { mode: 'browse', icon: 'browse', tip: 'Browse — use the page normally (Esc)' },
  { mode: 'draw', icon: 'draw', tip: 'Draw shapes' },
  { mode: 'select', icon: 'select', tip: 'Pin elements' },
  { mode: 'text', icon: 'text', tip: 'Add notes' },
]

// Shape tools — visible only in draw mode via CSS on [data-mode='draw'].
const TOOLS: ReadonlyArray<{ tool: DrawTool; icon: IconName; tip: string }> = [
  { tool: 'rect', icon: 'rect', tip: 'Rectangle' },
  { tool: 'ellipse', icon: 'ellipse', tip: 'Ellipse' },
  { tool: 'arrow', icon: 'arrow', tip: 'Arrow' },
  { tool: 'highlight', icon: 'highlight', tip: 'Highlight' },
  { tool: 'pen', icon: 'pen', tip: 'Pen' },
]

// Utility actions rendered before the terminal divider.
const ACTIONS: ReadonlyArray<{ event: string; icon: IconName; tip: string }> = [
  { event: 'annotate:undo', icon: 'undo', tip: 'Undo' },
  { event: 'annotate:panel', icon: 'panel', tip: 'Review session' },
  { event: 'annotate:minimize', icon: 'minimize', tip: 'Minimize — session keeps running' },
]

// Terminal actions (end / export the session). Isolated behind a divider so a
// stray click can't fire publish/discard while reaching for a tool.
const TERMINAL_ACTIONS: ReadonlyArray<{ event: string; icon: IconName; tip: string }> = [
  { event: 'annotate:publish', icon: 'publish', tip: 'Export feedback (all pages)' },
  { event: 'annotate:discard', icon: 'discard', tip: 'Discard session' },
]

export function buildToolbar(overlay: Overlay): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'annotate-toolbar'
  bar.dataset['mode'] = overlay.mode

  // Brand mark (non-interactive identity anchor).
  const brand = document.createElement('div')
  brand.className = 'annotate-brand'
  brand.setAttribute('aria-hidden', 'true')
  brand.innerHTML = icon('brand', { size: 18 })
  bar.appendChild(brand)

  // Mode group with a sliding active-indicator behind the current mode.
  const modes = document.createElement('div')
  modes.className = 'annotate-modes'
  const indicator = document.createElement('div')
  indicator.className = 'annotate-mode-indicator'
  indicator.setAttribute('aria-hidden', 'true')
  modes.appendChild(indicator)
  for (const { mode, icon: ic, tip } of MODES) {
    const btn = makeIconButton(ic, tip)
    btn.dataset['mode'] = mode
    btn.addEventListener('click', () => overlay.setMode(mode))
    modes.appendChild(btn)
  }
  bar.appendChild(modes)

  // Shape-tool palette (visible only in draw mode via CSS on [data-mode]).
  const tools = document.createElement('div')
  tools.className = 'annotate-tools'
  for (const { tool, icon: ic, tip } of TOOLS) {
    const btn = makeIconButton(ic, tip)
    btn.classList.add('annotate-tool')
    btn.dataset['tool'] = tool
    if (tool === overlay.tool) btn.dataset['active'] = ''
    btn.addEventListener('click', () => {
      overlay.tool = tool
      for (const el of tools.querySelectorAll<HTMLElement>('.annotate-tool')) {
        if (el === btn) el.dataset['active'] = ''
        else delete el.dataset['active']
      }
      overlay.hostEl.dispatchEvent(new CustomEvent('annotate:tool', { detail: { tool } }))
    })
    tools.appendChild(btn)
  }
  bar.appendChild(tools)

  // Color swatches (visible only in draw mode via CSS on [data-mode])
  const swatches = document.createElement('div')
  swatches.className = 'annotate-swatches'
  for (const { value: color } of DRAW_COLORS) {
    const swatch = makeButton(COLOR_TIPS[color] ?? color)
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
  const addAction = ({ event, icon: ic, tip }: { event: string; icon: IconName; tip: string }): void => {
    const btn = makeIconButton(ic, tip)
    btn.dataset['action'] = event
    btn.addEventListener('click', () => {
      overlay.hostEl.dispatchEvent(new CustomEvent(event))
    })
    bar.appendChild(btn)
  }
  for (const action of ACTIONS) addAction(action)

  // Theme toggle (sun/moon swapped via CSS on the host's data-theme).
  const theme = makeButton('Theme')
  theme.classList.add('annotate-theme-toggle')
  theme.dataset['action'] = 'annotate:theme'
  theme.append(iconEl('sun', { className: 'an-ico-sun' }), iconEl('moon', { className: 'an-ico-moon' }))
  theme.addEventListener('click', () => {
    overlay.hostEl.dispatchEvent(new CustomEvent('annotate:theme'))
  })
  bar.appendChild(theme)

  // Divider then the isolated terminal (publish / discard) group.
  bar.appendChild(separator())
  for (const action of TERMINAL_ACTIONS) addAction(action)

  // Status / annotation counter — updated by content/index.ts
  const status = document.createElement('span')
  status.className = 'annotate-status'
  bar.appendChild(status)

  return bar
}

function makeButton(tip: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  // Pure-CSS tooltip (see OVERLAY_CSS [data-tip]::after); aria-label for a11y.
  btn.dataset['tip'] = tip
  btn.setAttribute('aria-label', tip)
  return btn
}

function makeIconButton(name: IconName, tip: string): HTMLButtonElement {
  const btn = makeButton(tip)
  btn.innerHTML = icon(name)
  return btn
}

function separator(): HTMLElement {
  const sep = document.createElement('div')
  sep.className = 'annotate-sep'
  return sep
}
