// tests/integration/select.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { SelectController, shouldRetarget } from '../../src/content/modes/select'
import type { PinnedElement } from '../../src/shared/types'

describe('SelectController', () => {
  let pinned: PinnedElement[]
  let ctl: SelectController
  beforeEach(() => {
    document.body.innerHTML = `<button id="cta">Go</button><div data-annotate-root></div>`
    pinned = []
    ctl = new SelectController({
      getPinned: () => pinned,
      addPinned: (e) => pinned.push(e),
      removePinned: (id) => { pinned = pinned.filter((p) => p.id !== id) },
      nextId: () => `E${pinned.length + 1}`,
      annotationLayer: document.createElement('div'),
    })
  })

  it('pins a hovered element with full metadata', () => {
    ctl.pinElement(document.querySelector('#cta')!)
    expect(pinned[0]).toMatchObject({ id: 'E1', selector: '#cta', tag: 'button' })
  })

  it('never pins extension overlay nodes', () => {
    ctl.pinElement(document.querySelector('[data-annotate-root]')!)
    expect(pinned).toHaveLength(0)
  })

  describe('focusSurface (pointermove) vs. a live text field', () => {
    // The surface wants keyboard focus so Arrow keys drive the DOM tree walk, and
    // it asks for it on EVERY pointermove. The pin→note cadence focuses the new
    // note's textarea the instant a pin lands, so without a guard the next mouse
    // twitch yanked the caret out of the editor mid-sentence — and once focus
    // leaves the textarea, index.ts's window-level keydown handler takes over and
    // Escape discards the note instead of typing into it.
    function setup() {
      const surface = document.createElement('div')
      document.body.appendChild(surface)
      ctl.attach(surface)
      return { surface, move: () => surface.dispatchEvent(
        new MouseEvent('pointermove', { clientX: 10, clientY: 10 }),
      ) }
    }

    it('takes focus when nothing is being typed into', () => {
      const { surface, move } = setup()
      const focusSpy = vi.spyOn(surface, 'focus')
      move()
      expect(focusSpy).toHaveBeenCalled()
    })

    it('leaves focus alone while a textarea holds it', () => {
      const { surface, move } = setup()
      const ta = document.createElement('textarea')
      document.body.appendChild(ta)
      // happy-dom does not move activeElement on .focus(); stub the focus owner.
      const activeSpy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(ta)
      const focusSpy = vi.spyOn(surface, 'focus')
      move()
      activeSpy.mockRestore()
      expect(focusSpy).not.toHaveBeenCalled()
    })
  })

  it('pinning the same element twice unpins it (toggle)', () => {
    const el = document.querySelector('#cta')!
    ctl.pinElement(el)
    ctl.pinElement(el)
    expect(pinned).toHaveLength(0)
  })

  it('toggle-unpin still works after rehydration via renderAll', () => {
    const el = document.querySelector('#cta')!
    ctl.pinElement(el) // creates E1, pinned array has 1
    expect(pinned).toHaveLength(1)
    // simulate reload: fresh controller over the same persisted data
    const ctl2 = new SelectController({
      getPinned: () => pinned,
      addPinned: (e) => pinned.push(e),
      removePinned: (id) => { pinned = pinned.filter((p) => p.id !== id) },
      nextId: () => `E${pinned.length + 1}`,
      annotationLayer: document.createElement('div'),
    })
    ctl2.renderAll()
    ctl2.pinElement(el) // must TOGGLE-UNPIN, not duplicate
    expect(pinned).toHaveLength(0)
  })
})

describe('SelectController — DOM-tree walking', () => {
  let pinned: PinnedElement[]
  let ctl: SelectController
  let btn: Element, mid: Element, outer: Element
  beforeEach(() => {
    document.body.innerHTML = `
      <section id="outer"><div id="mid"><button id="cta">Go</button></div></section>
      <div data-annotate-root></div>`
    pinned = []
    ctl = new SelectController({
      getPinned: () => pinned,
      addPinned: (e) => pinned.push(e),
      removePinned: (id) => { pinned = pinned.filter((p) => p.id !== id) },
      nextId: () => `E${pinned.length + 1}`,
      annotationLayer: document.createElement('div'),
    })
    btn = document.querySelector('#cta')!
    mid = document.querySelector('#mid')!
    outer = document.querySelector('#outer')!
  })

  it('hover seeds a deepest→root path with the hovered element first', () => {
    ctl.hover(btn)
    const path = ctl.hoverPath
    expect(path[0]).toBe(btn) // deepest first
    expect(path).toContain(mid)
    expect(path).toContain(outer)
    expect(path[path.length - 1]).toBe(document.documentElement) // root last
    expect(ctl.currentTarget()).toBe(btn)
    expect(ctl.walkIndex).toBe(0)
  })

  it('the hover path never includes overlay nodes', () => {
    ctl.hover(btn)
    expect(ctl.hoverPath.some((el) => el.closest('[data-annotate-root]'))).toBe(false)
  })

  it('walkUp retargets toward the root; walkDown back toward the deepest', () => {
    ctl.hover(btn)
    expect(ctl.currentTarget()).toBe(btn)
    ctl.walkUp()
    expect(ctl.currentTarget()).toBe(mid)
    ctl.walkUp()
    expect(ctl.currentTarget()).toBe(outer)
    ctl.walkDown()
    expect(ctl.currentTarget()).toBe(mid)
  })

  it('walkDown is clamped at the deepest and walkUp at the root', () => {
    ctl.hover(btn)
    ctl.walkDown() // already deepest — no-op
    expect(ctl.currentTarget()).toBe(btn)
    for (let i = 0; i < 20; i++) ctl.walkUp() // saturate at the root
    expect(ctl.currentTarget()).toBe(document.documentElement)
  })

  it('pinCurrent pins the WALKED target, not the deepest hovered element', () => {
    ctl.hover(btn)
    ctl.walkUp() // now targeting #mid
    ctl.pinCurrent()
    expect(pinned).toHaveLength(1)
    expect(pinned[0]).toMatchObject({ selector: '#mid', element_id: 'mid' })
  })

  it('hovering a different deepest element rebuilds the path from scratch', () => {
    ctl.hover(btn)
    ctl.walkUp()
    ctl.walkUp() // walked up to #outer
    expect(ctl.currentTarget()).toBe(outer)
    // Move to a brand-new deepest element → index resets to 0.
    const other = document.createElement('a')
    other.id = 'link'
    document.body.appendChild(other)
    ctl.hover(other)
    expect(ctl.walkIndex).toBe(0)
    expect(ctl.currentTarget()).toBe(other)
    expect(ctl.hoverPath[0]).toBe(other)
  })

  it('hovering an overlay node clears the walk', () => {
    ctl.hover(btn)
    ctl.hover(document.querySelector('[data-annotate-root]')!)
    expect(ctl.hoverPath).toHaveLength(0)
    expect(ctl.currentTarget()).toBeNull()
  })
})

describe('shouldRetarget (hover hysteresis)', () => {
  const a = document.createElement('div')
  const b = document.createElement('span')

  it('never retargets to the same element', () => {
    expect(shouldRetarget(a, a, null, { x: 100, y: 100 })).toBe(false)
  })

  it('retargets to a different element when there is no prior reference point', () => {
    expect(shouldRetarget(a, b, null, { x: 5, y: 5 })).toBe(true)
  })

  it('retargets from nothing to a first element', () => {
    expect(shouldRetarget(null, a, null, { x: 0, y: 0 })).toBe(true)
  })

  it('holds the current target within the 4px hysteresis band', () => {
    // moved ~2.83px (< 4) → keep current even though the element differs
    expect(shouldRetarget(a, b, { x: 0, y: 0 }, { x: 2, y: 2 })).toBe(false)
  })

  it('retargets once the pointer has moved at least 4px', () => {
    expect(shouldRetarget(a, b, { x: 0, y: 0 }, { x: 4, y: 0 })).toBe(true)
  })

  it('a null candidate never retargets', () => {
    expect(shouldRetarget(a, null, null, { x: 50, y: 50 })).toBe(false)
  })
})
