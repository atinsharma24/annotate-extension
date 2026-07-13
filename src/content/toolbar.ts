// Toolbar for the Annotate overlay. Mode buttons call overlay.setMode; action
// buttons dispatch CustomEvents on the host element (content/index.ts listens
// there); color swatches store the current color on the overlay; shape-tool
// buttons (draw mode) set overlay.tool and dispatch annotate:tool.
import type { Overlay, DrawTool } from './overlay'

export type Mode = 'browse' | 'select' | 'draw' | 'text'

export const COLORS = ['#ff3333', '#3355ff', '#22aa55', '#ffaa00'] as const

const COLOR_TIPS: Record<string, string> = {
  '#ff3333': 'Red',
  '#3355ff': 'Blue',
  '#22aa55': 'Green',
  '#ffaa00': 'Orange',
}

const MODES: ReadonlyArray<{ mode: Mode; label: string; tip: string }> = [
  { mode: 'browse', label: '🖱', tip: 'Browse — use the page normally (Esc)' },
  { mode: 'draw', label: '✏️', tip: 'Draw shapes' },
  { mode: 'select', label: '⌖', tip: 'Pin elements' },
  { mode: 'text', label: '📝', tip: 'Add notes' },
]

// Shape tools — visible only in draw mode via CSS on [data-mode='draw'].
const TOOLS: ReadonlyArray<{ tool: DrawTool; label: string; tip: string }> = [
  { tool: 'rect', label: '▭', tip: 'Rectangle' },
  { tool: 'ellipse', label: '◯', tip: 'Ellipse' },
  { tool: 'arrow', label: '↗', tip: 'Arrow' },
  { tool: 'highlight', label: '🖍', tip: 'Highlight' },
  { tool: 'pen', label: '✏', tip: 'Pen' },
]

// Utility actions rendered before the terminal divider.
const ACTIONS: ReadonlyArray<{ event: string; label: string; tip: string }> = [
  { event: 'annotate:undo', label: '↩', tip: 'Undo' },
  { event: 'annotate:panel', label: '☰', tip: 'Review session' },
  { event: 'annotate:minimize', label: '–', tip: 'Minimize — session keeps running' },
]

// Terminal actions (end / export the session). Isolated behind a divider so a
// stray click can't fire publish/discard while reaching for a tool.
const TERMINAL_ACTIONS: ReadonlyArray<{ event: string; label: string; tip: string }> = [
  { event: 'annotate:publish', label: '📤', tip: 'Export feedback (all pages)' },
  { event: 'annotate:discard', label: '🗑', tip: 'Discard session' },
]

export function buildToolbar(overlay: Overlay): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'annotate-toolbar'
  bar.dataset['mode'] = overlay.mode

  // Mode toggles
  for (const { mode, label, tip } of MODES) {
    const btn = makeButton(label, tip)
    btn.dataset['mode'] = mode
    btn.addEventListener('click', () => overlay.setMode(mode))
    bar.appendChild(btn)
  }

  // Shape-tool palette (visible only in draw mode via CSS on [data-mode]).
  const tools = document.createElement('div')
  tools.className = 'annotate-tools'
  for (const { tool, label, tip } of TOOLS) {
    const btn = makeButton(label, tip)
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
  for (const color of COLORS) {
    const swatch = makeButton('', COLOR_TIPS[color] ?? color)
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
  const addAction = ({ event, label, tip }: { event: string; label: string; tip: string }): void => {
    const btn = makeButton(label, tip)
    btn.dataset['action'] = event
    btn.addEventListener('click', () => {
      overlay.hostEl.dispatchEvent(new CustomEvent(event))
    })
    bar.appendChild(btn)
  }
  for (const action of ACTIONS) addAction(action)

  // Divider then the isolated terminal (publish / discard) group.
  bar.appendChild(separator())
  for (const action of TERMINAL_ACTIONS) addAction(action)

  // Status / annotation counter — later tasks update `.annotate-status`
  const status = document.createElement('span')
  status.className = 'annotate-status'
  bar.appendChild(status)

  return bar
}

function makeButton(label: string, tip: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = label
  // Pure-CSS tooltip (see OVERLAY_CSS [data-tip]::after); aria-label for a11y.
  btn.dataset['tip'] = tip
  btn.setAttribute('aria-label', tip)
  return btn
}

function separator(): HTMLElement {
  const sep = document.createElement('div')
  sep.className = 'annotate-sep'
  return sep
}
