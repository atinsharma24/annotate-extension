// tests/unit/selector.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { generateSelector } from '../../src/content/lib/selector'

function mount(html: string): void {
  document.body.innerHTML = html
}
const $ = (s: string) => document.querySelector(s)!

describe('generateSelector', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('prefers a stable id', () => {
    mount('<button id="submit-button" class="css-1x2y3z">Go</button>')
    const el = $('button')
    const sel = generateSelector(el)
    expect(sel).toBe('#submit-button')
    expect(document.querySelectorAll(sel)).toHaveLength(1)
  })

  it('skips generated ids and falls through', () => {
    mount('<div><button id="ember123" data-testid="cta">Go</button></div>')
    expect(generateSelector($('button'))).toBe('[data-testid="cta"]')
  })

  it('prefers data-testid over classes', () => {
    mount('<button data-testid="cta" class="btn btn-primary">Go</button>')
    expect(generateSelector($('button'))).toBe('[data-testid="cta"]')
  })

  it('uses stable classes, never hashed ones', () => {
    mount(
      `<div><button class="css-9k2f cta">A</button><button class="css-9k2f other">B</button></div>`,
    )
    const sel = generateSelector($('button.cta'))
    expect(sel).not.toContain('css-9k2f')
    expect(document.querySelectorAll(sel)).toHaveLength(1)
    expect(document.querySelector(sel)).toBe($('button.cta'))
  })

  it('falls back to structural path when nothing is stable', () => {
    mount(`<ul><li class="css-a1b2">one</li><li class="css-a1b2">two</li></ul>`)
    const target = document.querySelectorAll('li')[1]!
    const sel = generateSelector(target)
    expect(document.querySelectorAll(sel)).toHaveLength(1)
    expect(document.querySelector(sel)).toBe(target)
  })

  it('always returns a selector that uniquely resolves to the element', () => {
    mount(`<main><section><div><p>a</p><p>b</p><p>c</p></div></section></main>`)
    for (const p of document.querySelectorAll('p')) {
      const sel = generateSelector(p)
      expect(document.querySelectorAll(sel)).toHaveLength(1)
      expect(document.querySelector(sel)).toBe(p)
    }
  })

  it('throws when asked to describe an extension overlay node', () => {
    mount(`<div data-annotate-root><button>x</button></div>`)
    expect(() => generateSelector($('button'))).toThrow()
  })
})
