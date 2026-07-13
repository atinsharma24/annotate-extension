// tests/unit/export.test.ts
import { describe, it, expect } from 'vitest'
import { buildAnnotationsJson, buildNotesMd, buildManifest } from '../../src/shared/export'
import type { Session } from '../../src/shared/types'

const session: Session = {
  id: 'abc', created_at: '2026-07-13T14:30:00Z', status: 'publishing',
  pages: [{
    page_id: 'page-01', url: 'https://app.example.com/pricing', title: 'Pricing',
    captured_at: '2026-07-13T14:31:00Z',
    viewport: { width: 1440, height: 900, dpr: 2 },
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
  it('annotations.json rewrites screenshot to bundle path and matches schema', () => {
    const out = JSON.parse(buildAnnotationsJson(session))
    expect(out.schema_version).toBe('1.1')
    expect(out.session_id).toBe('abc')
    expect(out.pages[0].screenshot).toBe('screenshots/page-01.png')
    expect(out.pages[0].elements[0].id).toBe('E1')
    expect(out.pages[0]).not.toHaveProperty('page_id_internal')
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

  it('manifest.json has session metadata', () => {
    const m = JSON.parse(buildManifest(session, '0.1.0'))
    expect(m).toMatchObject({ session_id: 'abc', page_count: 1, extension_version: '0.1.0' })
  })
})
