// tests/integration/select.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { SelectController } from '../../src/content/modes/select'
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
