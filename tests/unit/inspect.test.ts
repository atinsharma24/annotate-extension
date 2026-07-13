// tests/unit/inspect.test.ts
import { describe, it, expect } from 'vitest'
import { captureElement } from '../../src/content/lib/inspect'

describe('captureElement', () => {
  it('captures tag, id, classes, text excerpt, and curated css', () => {
    document.body.innerHTML =
      `<div style="display:flex;gap:8px"><button id="cta" class="btn primary">Start free trial now</button></div>`
    const el = document.querySelector('button')!
    const meta = captureElement(el, 'E1')
    expect(meta.id).toBe('E1')
    expect(meta.tag).toBe('button')
    expect(meta.element_id).toBe('cta')
    expect(meta.classes).toEqual(['btn', 'primary'])
    expect(meta.text_excerpt).toBe('Start free trial now')
    expect(meta.selector).toBe('#cta')
    expect(Object.keys(meta.computed_css)).toEqual(expect.arrayContaining(
      ['display', 'position', 'margin', 'padding', 'font-size', 'color', 'background-color']))
    expect(meta.parent_layout['display']).toBe('flex')
  })

  it('truncates text excerpt to 120 chars', () => {
    document.body.innerHTML = `<p>${'x'.repeat(300)}</p>`
    const meta = captureElement(document.querySelector('p')!, 'E1')
    expect(meta.text_excerpt).toHaveLength(120)
  })
})
