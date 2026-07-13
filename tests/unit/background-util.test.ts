import { describe, it, expect } from 'vitest'
import { downloadStamp, bytesToBase64, zipToDataUrl, prunEmptyPages } from '../../src/background/util'
import type { PageEntry, Session } from '../../src/shared/types'

function makePage(id: string, over: Partial<PageEntry> = {}): PageEntry {
  return {
    page_id: id,
    url: `https://a.com/${id}`,
    title: id,
    captured_at: null,
    viewport: null,
    screenshot: null,
    elements: [],
    drawings: [],
    notes: [],
    ...over,
  }
}

function makeSession(pages: PageEntry[]): Session {
  return { id: 's', created_at: '2026-07-13T00:00:00.000Z', status: 'active', pages }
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
