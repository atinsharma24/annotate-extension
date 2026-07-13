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

  it('starts in select mode and switches modes', () => {
    expect(overlay.mode).toBe('select')
    overlay.setMode('draw')
    expect(overlay.mode).toBe('draw')
  })

  it('hideChrome hides toolbar but keeps annotation layer visible', () => {
    overlay.hideChrome()
    expect(overlay.toolbarEl.style.display).toBe('none')
    expect(overlay.annotationLayerEl.style.display).not.toBe('none')
    overlay.showChrome()
    expect(overlay.toolbarEl.style.display).not.toBe('none')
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
    expect(overlay.toolbarEl.dataset['mode']).toBe('select')
    overlay.setMode('text')
    expect(overlay.toolbarEl.dataset['mode']).toBe('text')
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

  it('defaults color to #ff3333 and swatches update it', () => {
    expect(overlay.color).toBe('#ff3333')
    const swatch = overlay.toolbarEl.querySelector<HTMLButtonElement>('button[data-color="#3355ff"]')
    expect(swatch).toBeTruthy()
    swatch!.click()
    expect(overlay.color).toBe('#3355ff')
  })

  it.each([
    ['annotate:undo'],
    ['annotate:capture'],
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
