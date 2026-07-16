// tests/unit/export.test.ts
import { describe, it, expect } from 'vitest'
import { buildAnnotationsJson, buildNotesMd, buildManifest } from '../../src/shared/export'
import type { Session } from '../../src/shared/types'

const session: Session = {
  id: 'abc', created_at: '2026-07-13T14:30:00Z', status: 'publishing',
  environment: {
    user_agent: 'Mozilla/5.0 Test', platform: 'MacIntel', language: 'en-US',
    screen: { width: 1512, height: 982 }, dpr: 2,
    extension_version: '0.2.0', captured_at: '2026-07-13T14:30:00Z',
  },
  pages: [{
    // Internal id is opaque/unique; export must renumber it to page-01 by order.
    page_id: 'pmxk3f-9a2c', url: 'https://app.example.com/pricing', title: 'Pricing',
    captured_at: '2026-07-13T14:31:00Z',
    viewport: { width: 1440, height: 900, dpr: 2 },
    scroll: { x: 0, y: 640 },
    document_size: { width: 1440, height: 4200 },
    screenshot: 'data:image/png;base64,xxxx',
    elements: [{ id: 'E1', selector: 'button.cta', tag: 'button', element_id: null,
      classes: ['cta'], bbox_viewport: { x: 1, y: 2, w: 3, h: 4 },
      bbox_document: { x: 1, y: 2, w: 3, h: 4 }, text_excerpt: 'Start free trial',
      computed_css: {}, parent_layout: {} }],
    drawings: [],
    notes: [
      { id: 'N1', attached_to: 'E1', text: 'Align with card top edge' },
      { id: 'N2', attached_to: null, anchor: { x: 400, y: 300 }, text: 'Feels cramped' },
    ],
  }],
}

describe('export', () => {
  it('annotations.json renumbers page_id, rewrites screenshot to bundle path, and matches schema', () => {
    const out = JSON.parse(buildAnnotationsJson(session))
    expect(out.schema_version).toBe('1.3')
    expect(out.session_id).toBe('abc')
    // Opaque internal id is renumbered to the pretty export id by array order.
    expect(out.pages[0].page_id).toBe('page-01')
    expect(out.pages[0].screenshot).toBe('screenshots/page-01.png')
    expect(out.pages[0].elements[0].id).toBe('E1') // E/N/D ids are NOT renumbered
    expect(out.pages[0]).not.toHaveProperty('page_id_internal')
    // v1.3 additions ride along.
    expect(out.environment.user_agent).toBe('Mozilla/5.0 Test')
    expect(out.pages[0].scroll).toEqual({ x: 0, y: 640 })
    expect(out.pages[0].document_size).toEqual({ width: 1440, height: 4200 })
  })

  it('serializes environment as null for sessions without one', () => {
    const s = structuredClone(session)
    s.environment = null
    expect(JSON.parse(buildAnnotationsJson(s)).environment).toBeNull()
  })

  it('uncaptured pages export with null screenshot', () => {
    const s = structuredClone(session)
    s.pages[0]!.screenshot = null
    expect(JSON.parse(buildAnnotationsJson(s)).pages[0].screenshot).toBeNull()
  })

  it('notes.md groups by page and cross-references element ids', () => {
    const md = buildNotesMd(session)
    expect(md).toContain('## page-01 — Pricing')
    expect(md).toContain('https://app.example.com/pricing')
    expect(md).toContain('**N1** (on E1 `button.cta` — “Start free trial”): Align with card top edge')
    expect(md).toContain('**N2** (floating): Feels cramped')
  })

  it('annotations.json omits the priority key when a note has no priority', () => {
    const out = JSON.parse(buildAnnotationsJson(session))
    // Neither N1 nor N2 in the base session is prioritized.
    expect(out.pages[0].notes[0]).not.toHaveProperty('priority')
    expect(out.pages[0].notes[1]).not.toHaveProperty('priority')
  })

  it('annotations.json carries priority on prioritized notes', () => {
    const s = structuredClone(session)
    s.pages[0]!.notes[0]!.priority = 1
    const out = JSON.parse(buildAnnotationsJson(s))
    expect(out.pages[0].notes[0].priority).toBe(1)
  })

  it('notes.md tags prioritized notes and emits a Priorities section', () => {
    const s = structuredClone(session)
    s.pages[0]!.notes[0]!.priority = 2 // N1
    s.pages[0]!.notes[1]!.priority = 1 // N2
    const md = buildNotesMd(s)
    // Priorities section right after the H1, P1 before P2.
    const hIdx = md.indexOf('# Feedback notes')
    const prioIdx = md.indexOf('## Priorities')
    const pageIdx = md.indexOf('## page-01')
    expect(prioIdx).toBeGreaterThan(hIdx)
    expect(prioIdx).toBeLessThan(pageIdx)
    expect(md).toContain('- P1 · page-01 · N2: Feels cramped')
    expect(md).toContain('- P2 · page-01 · N1: Align with card top edge')
    expect(md.indexOf('- P1 · page-01 · N2')).toBeLessThan(md.indexOf('- P2 · page-01 · N1'))
    // Inline note lines carry the [P#] tag next to the id.
    expect(md).toContain('**N1** [P2] (on E1')
    expect(md).toContain('**N2** [P1] (floating): Feels cramped')
  })

  it('notes.md omits the Priorities section when no note is prioritized', () => {
    expect(buildNotesMd(session)).not.toContain('## Priorities')
  })

  it('manifest.json has session metadata', () => {
    const m = JSON.parse(buildManifest(session, '0.1.0'))
    expect(m).toMatchObject({ session_id: 'abc', page_count: 1, extension_version: '0.1.0' })
  })
})
