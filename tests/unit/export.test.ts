// tests/unit/export.test.ts
import { describe, it, expect } from 'vitest'
import { buildAnnotationsJson, buildNotesMd, buildManifest, buildSubmissionPayload } from '../../src/shared/export'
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

  // --- v1.6 context fields (schema 1.3) --------------------------------------

  function contextSession(): Session {
    const s = structuredClone(session)
    s.pages[0]!.build = { sha: 'a3f9c21deadbeef42', source: 'meta' }
    s.pages[0]!.environment = 'local'
    s.pages[0]!.console_log = [
      { ts: 't1', kind: 'console.error', message: 'boom' },
      { ts: 't2', kind: 'console.warn', message: 'meh' },
      { ts: 't3', kind: 'network', message: 'GET /api → 500', status: 500 },
      { ts: 't4', kind: 'uncaught', message: 'ReferenceError' },
    ]
    return s
  }

  it('annotations.json carries build, environment, console_log per page', () => {
    const out = JSON.parse(buildAnnotationsJson(contextSession()))
    expect(out.pages[0].build).toEqual({ sha: 'a3f9c21deadbeef42', source: 'meta' })
    expect(out.pages[0].environment).toBe('local')
    expect(out.pages[0].console_log).toHaveLength(4)
  })

  it('annotations.json defaults missing context fields to null (legacy in-flight pages)', () => {
    // Base session predates v1.6 — no build/environment/console_log keys at all.
    const out = JSON.parse(buildAnnotationsJson(session))
    expect(out.pages[0].build).toBeNull()
    expect(out.pages[0].environment).toBeNull()
    expect(out.pages[0].console_log).toBeNull()
  })

  it('annotations.json carries errors_in_last_10s on notes when present', () => {
    const s = structuredClone(session)
    s.pages[0]!.notes[0]!.errors_in_last_10s = 3
    const out = JSON.parse(buildAnnotationsJson(s))
    expect(out.pages[0].notes[0].errors_in_last_10s).toBe(3)
    expect(out.pages[0].notes[1]).not.toHaveProperty('errors_in_last_10s')
  })

  it('notes.md page header carries the build · environment · error-count line', () => {
    const md = buildNotesMd(contextSession())
    // Short sha (7), environment, error count excluding warnings (3 of 4).
    expect(md).toContain('build a3f9c21 · local · 3 console errors')
    // Placed inside the page section, right after the url line.
    expect(md.indexOf('## page-01')).toBeLessThan(md.indexOf('build a3f9c21'))
  })

  it('notes.md context line degrades to unknowns for pages without context', () => {
    const md = buildNotesMd(session)
    expect(md).toContain('build unknown · unknown · 0 console errors')
  })

  it('notes.md context line uses singular for exactly one error', () => {
    const s = contextSession()
    s.pages[0]!.console_log = [{ ts: 't1', kind: 'console.error', message: 'boom' }]
    expect(buildNotesMd(s)).toContain('build a3f9c21 · local · 1 console error')
    expect(buildNotesMd(s)).not.toContain('1 console errors')
  })

  it('manifest.json carries source, extension version, and a per-page summary index', () => {
    const m = JSON.parse(buildManifest(contextSession(), '0.1.0'))
    expect(m.source).toBe('extension')
    expect(m.pages).toEqual([
      {
        page_id: 'page-01',
        url: 'https://app.example.com/pricing',
        environment: 'local',
        build_sha: 'a3f9c21deadbeef42',
        error_count: 3,
      },
    ])
  })

  it('manifest.json page index defaults to nulls/0 for legacy pages', () => {
    const m = JSON.parse(buildManifest(session, '0.1.0'))
    expect(m.pages).toEqual([
      {
        page_id: 'page-01',
        url: 'https://app.example.com/pricing',
        environment: null,
        build_sha: null,
        error_count: 0,
      },
    ])
  })
})

describe('buildSubmissionPayload (Orbiter submit path)', () => {
  it('carries per-page context + per-note errors_in_last_10s, with session and page environments coexisting', () => {
    const s = structuredClone(session)
    // Page-level context (v1.6): note the page-tier `environment` string is a
    // DIFFERENT field from the session-level SessionEnvironment object.
    s.pages[0]!.build = { sha: 'a3f9c21deadbeef42', source: 'meta' }
    s.pages[0]!.environment = 'local'
    s.pages[0]!.console_log = [{ ts: 't1', kind: 'console.error', message: 'boom' }]
    s.pages[0]!.notes[1]!.errors_in_last_10s = 3

    const out = buildSubmissionPayload(s, {
      'pmxk3f-9a2c': { file_key: 'uploads/u/page-01.png', url: 'https://r2.dev/page-01.png?v=1' },
    })

    // Renumbered id + R2 screenshot ref (not inline base64).
    expect(out.schema_version).toBe('1.3')
    expect(out.pages[0]!.page_id).toBe('page-01')
    expect(out.pages[0]!.screenshot).toEqual({
      file_key: 'uploads/u/page-01.png',
      url: 'https://r2.dev/page-01.png?v=1',
    })
    // Per-page context rides along (SubmissionPage spreads ...p).
    expect(out.pages[0]!.build).toEqual({ sha: 'a3f9c21deadbeef42', source: 'meta' })
    expect(out.pages[0]!.environment).toBe('local') // page tier
    expect(out.pages[0]!.console_log).toEqual([{ ts: 't1', kind: 'console.error', message: 'boom' }])
    expect(out.pages[0]!.notes[1]!.errors_in_last_10s).toBe(3)
    // The two `environment`s live at two levels without collision: the bundle
    // top-level carries the SessionEnvironment object.
    expect(out.environment).toMatchObject({ user_agent: 'Mozilla/5.0 Test' })
  })

  it('emits absent context keys (not nulls) for a legacy page — the submit path does not null-default', () => {
    // The base session predates v1.6: build/environment/console_log are absent.
    const out = buildSubmissionPayload(session, {})
    const page = out.pages[0]! as unknown as Record<string, unknown>
    expect('build' in page).toBe(false)
    expect('environment' in page).toBe(false)
    expect('console_log' in page).toBe(false)
  })
})
