// tests/integration/overlay.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountOverlay, type Overlay, type Mode } from '../../src/content/overlay'

describe('overlay', () => {
  let overlay: Overlay
  beforeEach(() => { document.body.innerHTML = ''; overlay = mountOverlay() })

  it('mounts a single host with data-annotate-root and a shadow root', () => {
    const host = document.querySelector('[data-annotate-root]')
    expect(host).toBeTruthy()
    expect(mountOverlay()).toBe(overlay) // idempotent — second call returns existing
    expect(document.querySelectorAll('[data-annotate-root]')).toHaveLength(1)
  })

  it('starts in browse mode (v1.2 default) and switches modes', () => {
    expect(overlay.mode).toBe('browse')
    overlay.setMode('draw')
    expect(overlay.mode).toBe('draw')
  })

  it('hideChrome hides toolbar but keeps annotation layer visible', () => {
    overlay.hideChrome()
    expect(overlay.toolbarEl.style.visibility).toBe('hidden')
    expect(overlay.annotationLayerEl.style.visibility).not.toBe('hidden')
    overlay.showChrome()
    expect(overlay.toolbarEl.style.visibility).not.toBe('hidden')
  })

  it('hideChrome/showChrome use visibility, not display, so the toolbar\'s CSS entrance animation never replays', () => {
    // Regression guard for the auto-capture flicker bug: display:none/'' would
    // cancel + restart .annotate-toolbar's `annotate-rise` entrance animation
    // every time a silent auto-capture hides/shows the chrome, making a
    // background save look like a UI reload.
    expect(overlay.toolbarEl.style.display).toBe('')
    overlay.hideChrome()
    expect(overlay.toolbarEl.style.display).toBe('')
    overlay.showChrome()
    expect(overlay.toolbarEl.style.display).toBe('')
  })
})

describe('overlay extras (toolbar, events, color, subscriptions)', () => {
  let overlay: Overlay
  beforeEach(() => {
    // ensure a fresh instance regardless of module-level singleton state
    mountOverlay().destroy()
    overlay = mountOverlay()
  })
  afterEach(() => { overlay.destroy() })

  it('destroy removes the host and allows a fresh mount', () => {
    overlay.destroy()
    expect(document.querySelector('[data-annotate-root]')).toBeNull()
    const next = mountOverlay()
    expect(next).not.toBe(overlay)
    overlay = next
  })

  it('exposes the host element as hostEl', () => {
    expect(overlay.hostEl).toBe(document.querySelector('[data-annotate-root]'))
    expect(overlay.shadow.host).toBe(overlay.hostEl)
  })

  it('toolbar reflects the active mode via [data-mode]', () => {
    expect(overlay.toolbarEl.dataset['mode']).toBe('browse')
    overlay.setMode('text')
    expect(overlay.toolbarEl.dataset['mode']).toBe('text')
  })

  it('browse mode button is first, carries a data-tip, and switches to browse', () => {
    const modeButtons = overlay.toolbarEl.querySelectorAll<HTMLButtonElement>('button[data-mode]')
    expect(modeButtons[0]!.dataset['mode']).toBe('browse')
    const browseBtn = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-mode="browse"]')
    expect(browseBtn).toBeTruthy()
    expect((browseBtn!.getAttribute('data-tip') ?? '').length).toBeGreaterThan(0)
    overlay.setMode('draw')
    browseBtn!.click()
    expect(overlay.mode).toBe('browse')
  })

  it('mode buttons call setMode', () => {
    const drawBtn = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-mode="draw"]')
    expect(drawBtn).toBeTruthy()
    drawBtn!.click()
    expect(overlay.mode).toBe('draw')
    const selectBtn = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-mode="select"]')
    selectBtn!.click()
    expect(overlay.mode).toBe('select')
  })

  it('onModeChange notifies subscribers with the new mode', () => {
    const seen: Mode[] = []
    overlay.onModeChange((m) => seen.push(m))
    overlay.setMode('draw')
    overlay.setMode('text')
    expect(seen).toEqual(['draw', 'text'])
  })

  it('defaults color to #ef4444 and swatches update it', () => {
    expect(overlay.color).toBe('#ef4444')
    const swatch = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-color="#3b82f6"]')
    expect(swatch).toBeTruthy()
    swatch!.click()
    expect(overlay.color).toBe('#3b82f6')
  })

  it.each([
    ['annotate:undo'],
    ['annotate:publish'],
    ['annotate:discard'],
  ])('%s button dispatches a CustomEvent on the host element', (eventName) => {
    const handler = vi.fn()
    overlay.hostEl.addEventListener(eventName, handler)
    const btn = overlay.toolbarEl.querySelector<HTMLButtonElement>(`button[data-action="${eventName}"]`)
    expect(btn).toBeTruthy()
    btn!.click()
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('has a status span later tasks can update', () => {
    expect(overlay.toolbarEl.querySelector('.annotate-status')).toBeTruthy()
  })

  it('annotation layer is click-through by default (pointer-events none via CSS)', () => {
    // structural: the stylesheet must declare pointer-events: none for the layer
    const style = overlay.shadow.querySelector('style')
    expect(style?.textContent).toMatch(/\.annotation-layer\s*{[^}]*pointer-events:\s*none/)
  })
})

describe('overlay v1.1 chrome (tooltips, tools, minimize, toast, hint)', () => {
  let overlay: Overlay
  beforeEach(() => {
    mountOverlay().destroy()
    overlay = mountOverlay()
  })
  afterEach(() => { overlay.destroy() })

  it('every toolbar button carries a non-empty data-tip', () => {
    const btns = overlay.toolbarEl.querySelectorAll<HTMLButtonElement>('button')
    expect(btns.length).toBeGreaterThan(0)
    for (const btn of btns) {
      const tip = btn.getAttribute('data-tip')
      expect(tip, `button "${btn.textContent}" is missing data-tip`).toBeTruthy()
      expect((tip ?? '').length).toBeGreaterThan(0)
    }
  })

  it('has no snapshot button (auto-snapshot owns capture; panel re-snapshots)', () => {
    const cap = overlay.toolbarEl.querySelector('button[data-action="annotate:capture"]')
    expect(cap).toBeNull()
  })

  it('publish button renders an icon with tip "Export feedback (all pages)"', () => {
    const pub = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-action="annotate:publish"]')
    expect(pub).toBeTruthy()
    // Redrawn line-icon (emoji retired) — the glyph is an inline <svg>.
    expect(pub!.querySelector('svg')).toBeTruthy()
    expect(pub!.getAttribute('data-tip')).toBe('Export feedback (all pages)')
    expect(pub!.getAttribute('aria-label')).toBe('Export feedback (all pages)')
  })

  it('places a divider before the terminal (publish / discard) group', () => {
    // The terminal group is isolated behind a divider so a stray click can't
    // fire publish/discard. Assert a separator sits immediately before publish.
    const pub = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-action="annotate:publish"]')
    expect(pub).toBeTruthy()
    expect(pub!.previousElementSibling?.classList.contains('annotate-sep')).toBe(true)
  })

  it('defaults tool to rect', () => {
    expect(overlay.tool).toBe('rect')
    const rectBtn = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-tool="rect"]')
    expect(rectBtn).toBeTruthy()
    expect(rectBtn!.hasAttribute('data-active')).toBe(true)
  })

  it('shape-tool buttons exist with data-tool attrs', () => {
    for (const tool of ['rect', 'ellipse', 'arrow', 'highlight', 'pen']) {
      expect(overlay.toolbarEl.querySelector(`button[data-tool="${tool}"]`)).toBeTruthy()
    }
  })

  it('tool button click updates overlay.tool, sets active, and fires annotate:tool', () => {
    const handler = vi.fn()
    overlay.hostEl.addEventListener('annotate:tool', handler as EventListener)
    const ellipse = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-tool="ellipse"]')
    ellipse!.click()
    expect(overlay.tool).toBe('ellipse')
    expect(ellipse!.hasAttribute('data-active')).toBe(true)
    // previous default is no longer active
    const rectBtn = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-tool="rect"]')
    expect(rectBtn!.hasAttribute('data-active')).toBe(false)
    expect(handler).toHaveBeenCalledTimes(1)
    const detail = (handler.mock.calls[0]![0] as CustomEvent).detail
    expect(detail).toEqual({ tool: 'ellipse' })
  })

  it('minimize button dispatches annotate:minimize', () => {
    const handler = vi.fn()
    overlay.hostEl.addEventListener('annotate:minimize', handler)
    const btn = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-action="annotate:minimize"]')
    expect(btn).toBeTruthy()
    btn!.click()
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('setMinimized(true) hides toolbar and shows a dot; annotation layer unaffected', () => {
    expect(overlay.minimized).toBe(false)
    overlay.setMinimized(true)
    expect(overlay.minimized).toBe(true)
    expect(overlay.toolbarEl.style.display).toBe('none')
    const dot = overlay.shadow.querySelector<HTMLElement>('.annotate-dot')
    expect(dot).toBeTruthy()
    expect(dot!.style.display).not.toBe('none')
    // annotation layer (drawings/pins) must stay visible
    expect(overlay.annotationLayerEl.style.display).not.toBe('none')
    overlay.setMinimized(false)
    expect(overlay.toolbarEl.style.display).not.toBe('none')
    expect(dot!.style.display).toBe('none')
  })

  it('a capture that fires while minimized does not leave the toolbar stuck invisible', () => {
    // Regression: showChrome() used to set visibility:hidden when minimized,
    // while setMinimized() only ever writes `display` — so restoring from the dot
    // brought back display but left visibility:hidden, and the toolbar was gone
    // for good. Minimize owns `display`, capture-hide owns `visibility`.
    overlay.setMinimized(true)
    overlay.hideChrome()
    overlay.showChrome()
    overlay.setMinimized(false)
    expect(overlay.toolbarEl.style.visibility).not.toBe('hidden')
    expect(overlay.toolbarEl.style.display).not.toBe('none')
  })

  it('setDotLabel updates the dot text', () => {
    overlay.setDotLabel('3 pages')
    const dot = overlay.shadow.querySelector<HTMLElement>('.annotate-dot')
    expect(dot!.textContent).toContain('3 pages')
  })

  it('clicking the dot restores and fires annotate:restore', () => {
    const restore = vi.fn()
    overlay.hostEl.addEventListener('annotate:restore', restore)
    overlay.setMinimized(true)
    const dot = overlay.shadow.querySelector<HTMLButtonElement>('.annotate-dot')
    dot!.click()
    expect(overlay.minimized).toBe(false)
    expect(overlay.toolbarEl.style.display).not.toBe('none')
    expect(restore).toHaveBeenCalledTimes(1)
  })

  it('toast renders then auto-removes; repeated calls replace it', () => {
    vi.useFakeTimers()
    try {
      overlay.toast('Saved', 2500)
      let toast = overlay.shadow.querySelector('.annotate-toast')
      expect(toast).toBeTruthy()
      expect(toast!.textContent).toBe('Saved')
      // second call replaces the first — still only one toast
      overlay.toast('Published', 2500)
      const toasts = overlay.shadow.querySelectorAll('.annotate-toast')
      expect(toasts).toHaveLength(1)
      expect(toasts[0]!.textContent).toBe('Published')
      vi.advanceTimersByTime(2600)
      expect(overlay.shadow.querySelector('.annotate-toast')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('showHint renders a dismissible 3-step strip; × removes it', () => {
    overlay.showHint()
    const hint = overlay.shadow.querySelector<HTMLElement>('.annotate-hint')
    expect(hint).toBeTruthy()
    expect(hint!.textContent).toContain('Pick a tool')
    expect(hint!.textContent).toContain('Browse')
    expect(hint!.textContent).toContain('Publish')
    expect(hint!.textContent).toContain('automatic')
    const close = hint!.querySelector<HTMLButtonElement>('.annotate-hint-close')
    expect(close).toBeTruthy()
    close!.click()
    expect(overlay.shadow.querySelector('.annotate-hint')).toBeNull()
  })

  it('exposes mode-cursor helper classes in the stylesheet', () => {
    const css = overlay.shadow.querySelector('style')?.textContent ?? ''
    expect(css).toMatch(/\.annotate-cursor-draw\s*{[^}]*cursor:\s*crosshair/)
  })
})
