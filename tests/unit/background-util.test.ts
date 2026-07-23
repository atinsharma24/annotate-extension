import { describe, it, expect } from 'vitest'
import {
  downloadStamp,
  bytesToBase64,
  zipToDataUrl,
  prunEmptyPages,
  mergeCaptureIntoSession,
  backfillEnvironments,
} from '../../src/background/util'
import type { PageEntry, PinnedElement, Session } from '../../src/shared/types'

function makePage(id: string, over: Partial<PageEntry> = {}): PageEntry {
  return {
    page_id: id,
    url: `https://a.com/${id}`,
    title: id,
    captured_at: null,
    viewport: null,
    scroll: null,
    document_size: null,
    screenshot: null,
    elements: [],
    drawings: [],
    notes: [],
    ...over,
  }
}

function makeElement(id: string, over: Partial<PinnedElement> = {}): PinnedElement {
  return {
    id,
    selector: 'div',
    tag: 'div',
    element_id: null,
    classes: [],
    bbox_viewport: { x: 0, y: 0, w: 1, h: 1 },
    bbox_document: { x: 0, y: 0, w: 1, h: 1 },
    text_excerpt: '',
    computed_css: {},
    parent_layout: {},
    ...over,
  }
}

function makeSession(pages: PageEntry[]): Session {
  return { id: 's', created_at: '2026-07-13T00:00:00.000Z', status: 'active', environment: null, pages }
}

describe('downloadStamp', () => {
  it('formats an ISO timestamp into a filename-safe stamp (colons/dots → dashes, trimmed to seconds)', () => {
    expect(downloadStamp('2026-07-13T14:30:00.000Z')).toBe('2026-07-13T14-30-00')
  })

  it('is always 19 chars (date + T + time to seconds)', () => {
    expect(downloadStamp('2026-01-02T03:04:05.678Z')).toHaveLength(19)
    expect(downloadStamp('2026-01-02T03:04:05.678Z')).toBe('2026-01-02T03-04-05')
  })
})

describe('bytesToBase64', () => {
  function roundTrip(bytes: Uint8Array): Uint8Array {
    return Uint8Array.from(atob(bytesToBase64(bytes)), (c) => c.charCodeAt(0))
  }

  it('round-trips an empty payload', () => {
    expect(bytesToBase64(new Uint8Array(0))).toBe('')
  })

  it('round-trips a small payload including edge byte values', () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 65, 66, 67])
    expect(Array.from(roundTrip(bytes))).toEqual(Array.from(bytes))
  })

  it('round-trips a >64KB random payload without call-stack overflow', () => {
    const bytes = new Uint8Array(70_003) // not a multiple of the 0x8000 chunk size
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
    const back = roundTrip(bytes)
    expect(back.length).toBe(bytes.length)
    expect(Array.from(back)).toEqual(Array.from(bytes))
  })
})

describe('zipToDataUrl', () => {
  it('prefixes the base64 zip with the application/zip data-URL header', () => {
    const bytes = new Uint8Array([80, 75, 3, 4]) // "PK\x03\x04" zip magic
    const url = zipToDataUrl(bytes)
    expect(url.startsWith('data:application/zip;base64,')).toBe(true)
    const b64 = url.slice('data:application/zip;base64,'.length)
    expect(Array.from(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).toEqual([80, 75, 3, 4])
  })
})

describe('prunEmptyPages', () => {
  it('drops pages with zero elements, drawings, notes and no screenshot', () => {
    const s = makeSession([
      makePage('page-01', { notes: [{ id: 'N1', attached_to: null, text: 'hi' }] }),
      makePage('page-02'), // empty → pruned
      makePage('page-03', { screenshot: 'data:image/png;base64,xxx' }),
    ])
    const pruned = prunEmptyPages(s)
    expect(pruned.pages.map((p) => p.page_id)).toEqual(['page-01', 'page-03'])
  })

  it('does not renumber surviving page_ids', () => {
    const s = makeSession([
      makePage('page-01'), // empty → pruned
      makePage('page-02', { drawings: [{ id: 'D1', type: 'pen', color: '#000', points: [[0, 0]] }] }),
    ])
    const pruned = prunEmptyPages(s)
    expect(pruned.pages.map((p) => p.page_id)).toEqual(['page-02'])
  })

  it('keeps a page with only a screenshot (captured but unannotated)', () => {
    const s = makeSession([makePage('page-01', { screenshot: 'data:image/png;base64,xxx' })])
    expect(prunEmptyPages(s).pages).toHaveLength(1)
  })

  it('keeps a page with only pinned elements', () => {
    const el = {
      id: 'E1', selector: 'div', tag: 'div', element_id: null, classes: [],
      bbox_viewport: { x: 0, y: 0, w: 1, h: 1 }, bbox_document: { x: 0, y: 0, w: 1, h: 1 },
      text_excerpt: '', computed_css: {}, parent_layout: {},
    }
    const s = makeSession([makePage('page-01', { elements: [el] })])
    expect(prunEmptyPages(s).pages).toHaveLength(1)
  })

  it('returns an empty pages array when everything is empty', () => {
    const s = makeSession([makePage('page-01'), makePage('page-02')])
    expect(prunEmptyPages(s).pages).toHaveLength(0)
  })

  it('is pure — does not mutate the input session', () => {
    const s = makeSession([makePage('page-01'), makePage('page-02', { notes: [{ id: 'N1', attached_to: null, text: 'x' }] })])
    prunEmptyPages(s)
    expect(s.pages).toHaveLength(2)
  })
})

describe('mergeCaptureIntoSession', () => {
  it('keeps annotations added mid-capture alongside the freshly-captured screenshot fields', () => {
    // capturedPage = the stale snapshot loaded at capture start, stamped by
    // capturePage with the new screenshot/captured_at/viewport but WITHOUT the
    // note the user added during the capture round-trip.
    const capturedPage = makePage('page-01', {
      screenshot: 'data:image/png;base64,shot',
      captured_at: '2026-07-13T15:00:00.000Z',
      viewport: { width: 1440, height: 900, dpr: 2 },
      scroll: { x: 0, y: 640 },
      document_size: { width: 1440, height: 4200 },
    })
    // fresh = re-loaded session (authoritative for annotations): has the note,
    // but still the pre-capture null screenshot.
    const fresh = makeSession([
      makePage('page-01', {
        notes: [{ id: 'N1', attached_to: null, text: 'added mid-capture' }],
      }),
    ])

    const merged = mergeCaptureIntoSession(fresh, capturedPage)

    expect(merged).not.toBeNull()
    const p = merged!.pages[0]!
    expect(p.notes).toHaveLength(1)
    expect(p.notes[0]!.text).toBe('added mid-capture')
    expect(p.screenshot).toBe('data:image/png;base64,shot')
    expect(p.captured_at).toBe('2026-07-13T15:00:00.000Z')
    expect(p.viewport).toEqual({ width: 1440, height: 900, dpr: 2 })
    expect(p.scroll).toEqual({ x: 0, y: 640 })
    expect(p.document_size).toEqual({ width: 1440, height: 4200 })
  })

  it('applies and clears per-element stale flags by id, leaving mid-capture elements untouched', () => {
    // capture verdict: E1 went stale, E2 re-resolved (no stale prop).
    const capturedPage = makePage('page-01', {
      screenshot: 'data:image/png;base64,shot',
      elements: [makeElement('E1', { stale: true }), makeElement('E2')],
    })
    // fresh: E1 was clean, E2 was previously stale, E3 pinned mid-capture (not
    // seen by the capture selector check).
    const fresh = makeSession([
      makePage('page-01', {
        elements: [makeElement('E1'), makeElement('E2', { stale: true }), makeElement('E3')],
      }),
    ])

    const merged = mergeCaptureIntoSession(fresh, capturedPage)!
    const els = merged.pages[0]!.elements

    expect(els[0]!.stale).toBe(true) // applied
    expect('stale' in els[1]!).toBe(false) // cleared
    expect('stale' in els[2]!).toBe(false) // mid-capture element untouched
    expect(els).toHaveLength(3)
  })

  it('returns null when the fresh session is null (discarded mid-capture) so the caller skips the save', () => {
    expect(mergeCaptureIntoSession(null, makePage('page-01', { screenshot: 'x' }))).toBeNull()
  })

  it('returns the fresh session unchanged when no page matches the captured page_id', () => {
    const fresh = makeSession([makePage('page-02', { notes: [{ id: 'N1', attached_to: null, text: 'x' }] })])
    const merged = mergeCaptureIntoSession(fresh, makePage('page-01', { screenshot: 'shot' }))
    expect(merged).toBe(fresh)
    expect(merged!.pages.map((p) => p.page_id)).toEqual(['page-02'])
    expect(merged!.pages[0]!.screenshot).toBeNull()
  })

  it('does not overwrite fresh annotations on the matched page', () => {
    const capturedPage = makePage('page-01', {
      screenshot: 'shot',
      // stale snapshot: no drawings (they were added after capture began)
    })
    const fresh = makeSession([
      makePage('page-01', {
        drawings: [{ id: 'D1', type: 'pen', color: '#000', points: [[0, 0]] }],
      }),
    ])
    const merged = mergeCaptureIntoSession(fresh, capturedPage)!
    expect(merged.pages[0]!.drawings).toHaveLength(1)
    expect(merged.pages[0]!.screenshot).toBe('shot')
  })
})

describe('mergeCaptureIntoSession — v1.6 context fields', () => {
  it('copies build, environment, console_log, collector_error onto the fresh page', () => {
    const log = [{ ts: 't', kind: 'console.error' as const, message: 'boom' }]
    const capturedPage = makePage('page-01', {
      screenshot: 'shot',
      build: { sha: 'abc1234def', source: 'meta' },
      environment: 'local',
      console_log: log,
      collector_error: 'partial: snapshot failed',
    })
    const fresh = makeSession([makePage('page-01')])
    const merged = mergeCaptureIntoSession(fresh, capturedPage)!
    const p = merged.pages[0]!
    expect(p.build).toEqual({ sha: 'abc1234def', source: 'meta' })
    expect(p.environment).toBe('local')
    expect(p.console_log).toEqual(log)
    expect(p.collector_error).toBe('partial: snapshot failed')
  })

  it('clears a stale collector_error when the captured page has none', () => {
    const capturedPage = makePage('page-01', {
      build: { sha: null, source: null }, environment: 'unknown', console_log: [],
    })
    const fresh = makeSession([makePage('page-01', { collector_error: 'old failure' })])
    const merged = mergeCaptureIntoSession(fresh, capturedPage)!
    expect('collector_error' in merged.pages[0]!).toBe(false)
  })
})

describe('backfillEnvironments', () => {
  const cfg = { staging: [], production: ['example.com'] }

  it('classifies pages whose environment is still null (uncaptured pages)', () => {
    const s = makeSession([
      makePage('page-01', { url: 'http://localhost:3000/a', environment: null }),
      makePage('page-02', { url: 'https://app.example.com/b' }), // legacy: field absent
    ])
    const out = backfillEnvironments(s, cfg)
    expect(out.pages[0]!.environment).toBe('local')
    expect(out.pages[1]!.environment).toBe('production')
  })

  it('leaves capture-time classifications untouched and does not mutate the input', () => {
    const s = makeSession([makePage('page-01', { url: 'http://localhost:3000/', environment: 'staging' })])
    const out = backfillEnvironments(s, cfg)
    expect(out.pages[0]!.environment).toBe('staging')
    const s2 = makeSession([makePage('page-01', { url: 'http://localhost:3000/', environment: null })])
    const out2 = backfillEnvironments(s2, cfg)
    expect(s2.pages[0]!.environment).toBeNull()
    expect(out2.pages[0]!.environment).toBe('local')
  })
})
