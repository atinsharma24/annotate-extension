// tests/unit/capture.test.ts
import { describe, it, expect, vi } from 'vitest'
import { isRestrictedUrl, capturePage } from '../../src/background/capture'

describe('isRestrictedUrl', () => {
  it.each(['chrome://extensions', 'chrome-extension://abc/x.html',
           'https://chromewebstore.google.com/detail/x', 'about:blank', 'edge://settings',
           'file:///Users/x/page.html'])(
    'rejects %s', (u) => expect(isRestrictedUrl(u)).toBe(true))
  it.each(['https://app.example.com/pricing', 'http://localhost:3000/'])(
    'allows %s', (u) => expect(isRestrictedUrl(u)).toBe(false))
})

describe('capturePage', () => {
  it('hides chrome, captures, shows chrome, stamps page entry', async () => {
    const calls: string[] = []
    const deps = {
      sendToTab: vi.fn(async (_tab: number, msg: { kind: string }) => void calls.push(msg.kind)),
      captureTab: vi.fn(async () => { calls.push('CAPTURE'); return 'data:image/png;base64,x' }),
      checkSelectors: vi.fn(async () => ({ E1: true, E2: false })),
      now: () => '2026-07-13T15:00:00Z',
    }
    const page = { page_id: 'page-01', screenshot: null, captured_at: null, viewport: null,
      scroll: null, document_size: null,
      elements: [{ id: 'E1' }, { id: 'E2' }], drawings: [], notes: [],
      url: 'https://a.com', title: 'A' }
    await capturePage(1, page as never, {
      viewport: { width: 1440, height: 900, dpr: 2 },
      scroll: { x: 0, y: 640 },
      documentSize: { width: 1440, height: 4200 },
    }, deps)
    expect(calls).toEqual(['HIDE_CHROME', 'CAPTURE', 'SHOW_CHROME'])
    expect(page.screenshot).toBe('data:image/png;base64,x')
    expect(page.captured_at).toBe('2026-07-13T15:00:00Z')
    expect(page.viewport).toEqual({ width: 1440, height: 900, dpr: 2 })
    expect(page.scroll).toEqual({ x: 0, y: 640 })
    expect(page.document_size).toEqual({ width: 1440, height: 4200 })
    expect((page.elements[1] as { stale?: boolean }).stale).toBe(true)
    expect((page.elements[0] as { stale?: boolean }).stale).toBeUndefined()
  })

  it('clears a previously-set stale flag when the element re-resolves', async () => {
    const deps = {
      sendToTab: vi.fn(async () => {}),
      captureTab: vi.fn(async () => 'data:image/png;base64,x'),
      checkSelectors: vi.fn(async () => ({ E1: true })),
      now: () => '2026-07-13T15:00:00Z',
    }
    const page = { page_id: 'page-01', screenshot: null, captured_at: null, viewport: null,
      scroll: null, document_size: null,
      elements: [{ id: 'E1', stale: true }], drawings: [], notes: [],
      url: 'https://a.com', title: 'A' }
    await capturePage(1, page as never, {
      viewport: { width: 1440, height: 900, dpr: 2 },
      scroll: { x: 0, y: 0 },
      documentSize: { width: 1440, height: 900 },
    }, deps)
    expect('stale' in (page.elements[0] as object)).toBe(false)
  })

  it('always restores chrome even if capture throws', async () => {
    const deps = {
      sendToTab: vi.fn(async () => {}),
      captureTab: vi.fn(async () => { throw new Error('quota') }),
      checkSelectors: vi.fn(async () => ({})),
      now: () => '',
    }
    const page = { elements: [], drawings: [], notes: [] }
    await expect(capturePage(1, page as never, {
      viewport: { width: 0, height: 0, dpr: 1 },
      scroll: { x: 0, y: 0 },
      documentSize: { width: 0, height: 0 },
    }, deps)).rejects.toThrow()
    expect(deps.sendToTab).toHaveBeenLastCalledWith(1, { kind: 'SHOW_CHROME' })
  })
})
