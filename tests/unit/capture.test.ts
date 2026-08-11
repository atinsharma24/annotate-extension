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

// v1.6 context deps: neutral stubs for tests that don't care about them.
function contextDeps() {
  return {
    getPageContext: vi.fn(async () => ({
      build: { sha: null, source: null } as { sha: string | null; source: 'meta' | 'window' | null },
      console_log: [] as never[],
    })),
    getEnvironment: vi.fn(async () => 'unknown' as const),
  }
}

describe('capturePage', () => {
  it('hides chrome, captures, shows chrome, stamps page entry', async () => {
    const calls: string[] = []
    const deps = {
      sendToTab: vi.fn(async (_tab: number, msg: { kind: string }) => void calls.push(msg.kind)),
      captureTab: vi.fn(async () => { calls.push('CAPTURE'); return 'data:image/png;base64,x' }),
      checkSelectors: vi.fn(async () => ({ E1: true, E2: false })),
      now: () => '2026-07-13T15:00:00Z',
      ...contextDeps(),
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
      ...contextDeps(),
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
      ...contextDeps(),
    }
    const page = { elements: [], drawings: [], notes: [] }
    await expect(capturePage(1, page as never, {
      viewport: { width: 0, height: 0, dpr: 1 },
      scroll: { x: 0, y: 0 },
      documentSize: { width: 0, height: 0 },
    }, deps)).rejects.toThrow()
    expect(deps.sendToTab).toHaveBeenLastCalledWith(1, { kind: 'SHOW_CHROME' })
  })

  it('still sends SHOW_CHROME when the HIDE_CHROME send itself rejects', async () => {
    // Regression: HIDE_CHROME used to be sent OUTSIDE the try, so a rejected hide
    // threw before the finally existed and SHOW_CHROME was never sent — the
    // overlay stayed invisible indefinitely, because autoSnapshot swallows the
    // error and nothing else restores it.
    const calls: string[] = []
    const deps = {
      sendToTab: vi.fn(async (_tab: number, msg: { kind: string }) => {
        calls.push(msg.kind)
        if (msg.kind === 'HIDE_CHROME') throw new Error('port closed')
      }),
      captureTab: vi.fn(async () => 'data:image/png;base64,x'),
      checkSelectors: vi.fn(async () => ({})),
      now: () => '',
      ...contextDeps(),
    }
    const page = { elements: [], drawings: [], notes: [] }
    await expect(capturePage(1, page as never, {
      viewport: { width: 0, height: 0, dpr: 1 },
      scroll: { x: 0, y: 0 },
      documentSize: { width: 0, height: 0 },
    }, deps)).rejects.toThrow('port closed')
    // The screenshot never happened, but the UI was restored rather than orphaned.
    expect(calls).toEqual(['HIDE_CHROME', 'SHOW_CHROME'])
    expect(deps.captureTab).not.toHaveBeenCalled()
  })

  it('surfaces the original failure even when the SHOW_CHROME send also fails', async () => {
    const deps = {
      sendToTab: vi.fn(async (_tab: number, msg: { kind: string }) => {
        if (msg.kind === 'SHOW_CHROME') throw new Error('tab gone')
      }),
      captureTab: vi.fn(async () => { throw new Error('quota') }),
      checkSelectors: vi.fn(async () => ({})),
      now: () => '',
      ...contextDeps(),
    }
    const page = { elements: [], drawings: [], notes: [] }
    // 'quota' (the real cause), not 'tab gone' (the cleanup noise).
    await expect(capturePage(1, page as never, {
      viewport: { width: 0, height: 0, dpr: 1 },
      scroll: { x: 0, y: 0 },
      documentSize: { width: 0, height: 0 },
    }, deps)).rejects.toThrow('quota')
  })

  it('stamps build, environment, and console_log from the context deps', async () => {
    const log = [{ ts: '2026-07-14T00:00:00Z', kind: 'console.error' as const, message: 'boom' }]
    const deps = {
      sendToTab: vi.fn(async () => {}),
      captureTab: vi.fn(async () => 'data:image/png;base64,x'),
      checkSelectors: vi.fn(async () => ({})),
      now: () => '2026-07-14T15:00:00Z',
      getPageContext: vi.fn(async () => ({
        build: { sha: 'a3f9c21deadbeef', source: 'meta' as const },
        console_log: log,
      })),
      getEnvironment: vi.fn(async () => 'local' as const),
    }
    const page = { page_id: 'p1', screenshot: null, captured_at: null, viewport: null,
      scroll: null, document_size: null,
      elements: [], drawings: [], notes: [], url: 'http://localhost:3000/', title: 'A',
      collector_error: 'stale error from an earlier failed capture' }
    await capturePage(1, page as never, {
      viewport: { width: 1440, height: 900, dpr: 2 },
      scroll: { x: 0, y: 640 },
      documentSize: { width: 1440, height: 4200 },
    }, deps)
    const p = page as typeof page & {
      build?: unknown; environment?: unknown; console_log?: unknown
      scroll?: unknown; document_size?: unknown
    }
    expect(p.build).toEqual({ sha: 'a3f9c21deadbeef', source: 'meta' })
    expect(p.environment).toBe('local')
    expect(p.console_log).toEqual(log)
    // The intake fields (scroll/document_size) are stamped from CaptureInfo in
    // the same pass as the v1.6 context fields.
    expect(p.scroll).toEqual({ x: 0, y: 640 })
    expect(p.document_size).toEqual({ width: 1440, height: 4200 })
    // A clean context read clears any collector_error left by a prior capture.
    expect('collector_error' in p).toBe(false)
    expect(deps.getEnvironment).toHaveBeenCalledWith('http://localhost:3000/')
  })

  it('records nulls + collector_error (and still completes) when context deps fail', async () => {
    const deps = {
      sendToTab: vi.fn(async () => {}),
      captureTab: vi.fn(async () => 'data:image/png;base64,x'),
      checkSelectors: vi.fn(async () => ({})),
      now: () => '2026-07-14T15:00:00Z',
      getPageContext: vi.fn(async () => { throw new Error('CSP blocked') }),
      getEnvironment: vi.fn(async () => { throw new Error('storage gone') }),
    }
    const page = { page_id: 'p1', screenshot: null, captured_at: null, viewport: null,
      scroll: null, document_size: null,
      elements: [], drawings: [], notes: [], url: 'https://a.com/', title: 'A' }
    await capturePage(1, page as never, {
      viewport: { width: 1440, height: 900, dpr: 2 },
      scroll: { x: 0, y: 120 },
      documentSize: { width: 1440, height: 2000 },
    }, deps)
    const p = page as typeof page & {
      build?: { sha: string | null }; environment?: string
      console_log?: unknown; collector_error?: string
      scroll?: unknown; document_size?: unknown
    }
    expect(page.screenshot).toBe('data:image/png;base64,x') // capture itself succeeded
    expect(p.build).toEqual({ sha: null, source: null })
    expect(p.console_log).toBeNull()
    expect(p.collector_error).toContain('CSP blocked')
    expect(p.environment).toBe('unknown')
    // Context failure never fails capture — the intake fields still land.
    expect(p.scroll).toEqual({ x: 0, y: 120 })
    expect(p.document_size).toEqual({ width: 1440, height: 2000 })
  })
})

describe('capturePage full-page selection', () => {
  function baseDeps() {
    const calls: string[] = []
    return {
      calls,
      deps: {
        sendToTab: vi.fn(async () => {}),
        captureTab: vi.fn(async () => {
          calls.push('viewport')
          return 'data:image/png;base64,vp'
        }),
        captureFullTab: vi.fn(async () => {
          calls.push('full')
          return 'data:image/png;base64,full'
        }),
        checkSelectors: vi.fn(async () => ({})),
        now: () => '2026-07-13T15:00:00Z',
        ...contextDeps(),
      },
    }
  }
  const page = () => ({
    page_id: 'p1', screenshot: null, captured_at: null, viewport: null,
    scroll: null, document_size: null, elements: [], drawings: [], notes: [],
    url: 'https://a.com', title: 'A',
  })
  const tall = {
    viewport: { width: 1440, height: 900, dpr: 2 }, scroll: { x: 0, y: 0 },
    documentSize: { width: 1440, height: 5000 },
  }
  const short = {
    viewport: { width: 1440, height: 900, dpr: 2 }, scroll: { x: 0, y: 0 },
    documentSize: { width: 1440, height: 700 },
  }

  it('stitches a full-page shot when asked and the page overflows the viewport', async () => {
    const { calls, deps } = baseDeps()
    await capturePage(1, page() as never, tall, deps, true)
    expect(calls).toEqual(['full'])
    expect(deps.captureTab).not.toHaveBeenCalled()
  })

  it('uses a viewport shot when full-page is not requested', async () => {
    const { calls, deps } = baseDeps()
    await capturePage(1, page() as never, tall, deps, false)
    expect(calls).toEqual(['viewport'])
    expect(deps.captureFullTab).not.toHaveBeenCalled()
  })

  it('falls back to a viewport shot when the page already fits the viewport', async () => {
    const { calls, deps } = baseDeps()
    await capturePage(1, page() as never, short, deps, true)
    expect(calls).toEqual(['viewport'])
    expect(deps.captureFullTab).not.toHaveBeenCalled()
  })
})
