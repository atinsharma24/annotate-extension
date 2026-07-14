// tests/unit/collector.test.ts
// The collector runs in the page MAIN world; here we install it onto a fake
// window (plain event-target + console/fetch stubs) and drive each wrapped
// surface. The real DOM is never needed — the collector only touches
// console/fetch/XHR/addEventListener/dispatchEvent/PerformanceObserver, all
// injected through the `w` parameter of installCollector.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { installCollector, type CollectorWindow } from '../../src/content/collector.iife'

interface Snapshot {
  ts: string
  kind: string
  message: string
  stack?: string
  url?: string
  status?: number
  method?: string
  duration_ms?: number
}

type TestWindow = CollectorWindow & { console: Console }

function makeWindow(overrides: Partial<CollectorWindow> = {}): TestWindow {
  const listeners = new Map<string, ((ev: unknown) => void)[]>()
  const w: TestWindow = {
    console: { error: vi.fn(), warn: vi.fn() } as unknown as Console,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = listeners.get(type) ?? []
      arr.push(fn)
      listeners.set(type, arr)
    },
    dispatchEvent: (ev: { type: string }) => {
      for (const fn of listeners.get(ev.type) ?? []) fn(ev)
      return true
    },
    CustomEvent: class {
      type: string
      detail: unknown
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type
        this.detail = init?.detail
      }
    } as unknown as typeof CustomEvent,
    ...overrides,
  }
  return w
}

function snapshot(w: CollectorWindow): Snapshot[] {
  return (w as unknown as { __annotateCollector: { snapshot: () => Snapshot[] } })
    .__annotateCollector.snapshot()
}

describe('collector', () => {
  let w: TestWindow

  beforeEach(() => {
    w = makeWindow()
    installCollector(w)
  })

  it('records console.error and console.warn, calling the originals through', () => {
    const origError = vi.fn()
    const w2 = makeWindow({ console: { error: origError, warn: vi.fn() } as unknown as Console })
    installCollector(w2)
    w2.console.error('boom', 42)
    expect(origError).toHaveBeenCalledWith('boom', 42)
    const [entry] = snapshot(w2)
    expect(entry).toMatchObject({ kind: 'console.error', message: 'boom 42' })
    expect(typeof entry!.ts).toBe('string')

    w2.console.warn('careful')
    expect(snapshot(w2)[1]).toMatchObject({ kind: 'console.warn', message: 'careful' })
  })

  it('is idempotent — a second install never double-wraps', () => {
    installCollector(w)
    w.console.error('once')
    expect(snapshot(w)).toHaveLength(1)
  })

  it('serializes Error args with message and captures the stack', () => {
    const err = new Error('kaboom')
    w.console.error('failed:', err)
    const [entry] = snapshot(w)
    expect(entry!.message).toContain('failed:')
    expect(entry!.message).toContain('kaboom')
    expect(entry!.stack).toBeTruthy()
  })

  it('serializes circular objects without throwing and caps messages at 500 chars', () => {
    const circ: Record<string, unknown> = { a: 1 }
    circ.self = circ
    w.console.error(circ)
    expect(snapshot(w)[0]!.message).toContain('a')

    w.console.error('x'.repeat(2000))
    expect(snapshot(w)[1]!.message.length).toBeLessThanOrEqual(500)
  })

  it('keeps only the last 50 entries (ring buffer)', () => {
    for (let i = 0; i < 60; i++) w.console.error(`e${i}`)
    const snap = snapshot(w)
    expect(snap).toHaveLength(50)
    expect(snap[0]!.message).toBe('e10')
    expect(snap[49]!.message).toBe('e59')
  })

  it('records uncaught errors and unhandled rejections from window events', () => {
    w.dispatchEvent!({ type: 'error', message: 'ReferenceError: x is not defined', error: new Error('x is not defined') } as unknown as Event)
    w.dispatchEvent!({ type: 'unhandledrejection', reason: new Error('nope') } as unknown as Event)
    const snap = snapshot(w)
    expect(snap[0]).toMatchObject({ kind: 'uncaught' })
    expect(snap[0]!.message).toContain('x is not defined')
    expect(snap[1]).toMatchObject({ kind: 'unhandledrejection' })
    expect(snap[1]!.message).toContain('nope')
  })

  it('ignores non-script window error events (resource load errors carry no message)', () => {
    w.dispatchEvent!({ type: 'error', target: {} } as unknown as Event)
    expect(snapshot(w)).toHaveLength(0)
  })

  it('records fetch responses >= 400 with method, stripped url, status, duration', async () => {
    const w2 = makeWindow({
      fetch: vi.fn().mockResolvedValue({ status: 500 }) as unknown as typeof fetch,
    })
    installCollector(w2)
    const res = await w2.fetch!('https://api.example.com/users?token=SECRET', { method: 'POST' })
    expect(res.status).toBe(500) // pass-through untouched
    const [entry] = snapshot(w2)
    expect(entry).toMatchObject({ kind: 'network', method: 'POST', status: 500 })
    expect(entry!.url).toBe('https://api.example.com/users')
    expect(entry!.url).not.toContain('SECRET')
    expect(typeof entry!.duration_ms).toBe('number')
  })

  it('records fetch network failures (no status) and rethrows', async () => {
    const w2 = makeWindow({
      fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch,
    })
    installCollector(w2)
    await expect(w2.fetch!('https://api.example.com/x?a=1')).rejects.toThrow('Failed to fetch')
    const [entry] = snapshot(w2)
    expect(entry).toMatchObject({ kind: 'network', url: 'https://api.example.com/x' })
    expect(entry!.status).toBeUndefined()
  })

  it('does not record successful fetches', async () => {
    const w2 = makeWindow({
      fetch: vi.fn().mockResolvedValue({ status: 200 }) as unknown as typeof fetch,
    })
    installCollector(w2)
    await w2.fetch!('https://ok.example.com/')
    expect(snapshot(w2)).toHaveLength(0)
  })

  it('dispatches a __annotate_collector_entry event per entry with ts and kind only', () => {
    const seen: { ts: string; kind: string }[] = []
    w.addEventListener!('__annotate_collector_entry', ((ev: { detail?: { ts: string; kind: string } }) => {
      if (ev.detail) seen.push(ev.detail)
    }) as (ev: unknown) => void)
    w.console.error('boom')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ kind: 'console.error' })
    expect(Object.keys(seen[0]!).sort()).toEqual(['kind', 'ts'])
  })

  it('snapshot returns copies — mutating the result does not corrupt the buffer', () => {
    w.console.error('boom')
    const snap = snapshot(w)
    snap[0]!.message = 'tampered'
    expect(snapshot(w)[0]!.message).toBe('boom')
  })

  it('install never throws even when every surface is missing', () => {
    expect(() => installCollector({} as CollectorWindow)).not.toThrow()
  })
})
