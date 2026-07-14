// src/content/collector.iife.ts
// MAIN-world console/network collector, declared in the manifest at
// document_start (the `.iife.ts` name makes CRXJS emit it as a standalone
// self-contained bundle — no loader, no chrome.* dependency, safe in the page
// world). Keeps a 50-entry ring buffer of console errors/warnings, uncaught
// errors, unhandled rejections, and failed network requests.
//
// Contract with the rest of the extension:
//  - `window.__annotateCollector.snapshot()` → LogEntry[] copy; read by the
//    background via chrome.scripting.executeScript({ world: 'MAIN' }) at
//    capture time. Absent function ⇒ collector never ran on this page.
//  - Per entry, a `__annotate_collector_entry` CustomEvent ({ ts, kind } only)
//    is dispatched on window for the isolated-world content script's
//    errors_in_last_10s counter (same cross-world event pattern as the E2E
//    bridge).
//
// FAILURE ISOLATION: this script must never break the host page. Every wrap is
// individually try/caught, wrappers always call the original through, and
// install itself is a no-op on any throw.
//
// PRIVACY GUARDS: no request/response bodies, no headers, URLs query-stripped,
// messages capped at 500 chars.

const MAX_ENTRIES = 50
const MAX_MESSAGE = 500
const MAX_STACK = 1500
const INSTALLED_FLAG = '__annotateCollectorInstalled'

interface Entry {
  ts: string
  kind: 'console.error' | 'console.warn' | 'uncaught' | 'unhandledrejection' | 'network'
  message: string
  stack?: string
  url?: string
  status?: number
  method?: string
  duration_ms?: number
}

/** The window surface the collector touches — injectable for unit tests. */
export interface CollectorWindow {
  console?: Console
  fetch?: typeof fetch
  XMLHttpRequest?: typeof XMLHttpRequest
  PerformanceObserver?: typeof PerformanceObserver
  performance?: Performance
  addEventListener?: (type: string, fn: (ev: unknown) => void) => void
  dispatchEvent?: (ev: Event) => boolean
  CustomEvent?: typeof CustomEvent
}

function isErrorLike(v: unknown): v is Error {
  // instanceof fails across realms; duck-type as fallback.
  return (
    v instanceof Error ||
    (typeof v === 'object' && v !== null &&
      typeof (v as Error).message === 'string' && typeof (v as Error).stack === 'string')
  )
}

function isNodeLike(v: unknown): boolean {
  return (
    typeof v === 'object' && v !== null &&
    typeof (v as Node).nodeType === 'number' && typeof (v as Node).nodeName === 'string'
  )
}

function safeSerialize(v: unknown): string {
  try {
    if (typeof v === 'string') return v
    if (isErrorLike(v)) return `${(v as Error).name || 'Error'}: ${(v as Error).message}`
    if (isNodeLike(v)) {
      const el = v as HTMLElement
      const id = el.id ? `#${el.id}` : ''
      const cls = typeof el.className === 'string' && el.className
        ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.')
        : ''
      return `<${el.nodeName.toLowerCase()}${id}${cls}>`
    }
    if (typeof v === 'object' && v !== null) {
      const seen = new WeakSet<object>()
      const json = JSON.stringify(v, (_k, val: unknown) => {
        if (typeof val === 'bigint') return String(val)
        if (typeof val === 'object' && val !== null) {
          if (seen.has(val)) return '[Circular]'
          seen.add(val)
        }
        return val
      })
      return json ?? String(v)
    }
    return String(v)
  } catch {
    try {
      return String(v)
    } catch {
      return '[unserializable]'
    }
  }
}

function stripQuery(url: unknown): string {
  const s = String(url)
  try {
    const u = new URL(s)
    return u.origin + u.pathname
  } catch {
    return s.split('?')[0]!
  }
}

export function installCollector(w: CollectorWindow): void {
  try {
    const flagged = w as unknown as Record<string, unknown>
    if (flagged[INSTALLED_FLAG]) return
    flagged[INSTALLED_FLAG] = true

    const entries: Entry[] = []
    const nowMs = (): number => {
      try {
        return w.performance?.now() ?? Date.now()
      } catch {
        return Date.now()
      }
    }

    const record = (e: Omit<Entry, 'ts'>): void => {
      try {
        const entry: Entry = { ts: new Date().toISOString(), ...e }
        entry.message = entry.message.slice(0, MAX_MESSAGE)
        if (entry.stack) entry.stack = entry.stack.slice(0, MAX_STACK)
        entries.push(entry)
        if (entries.length > MAX_ENTRIES) entries.shift()
        if (w.dispatchEvent && w.CustomEvent) {
          w.dispatchEvent(
            new w.CustomEvent('__annotate_collector_entry', {
              detail: { ts: entry.ts, kind: entry.kind },
            }),
          )
        }
      } catch {
        /* recording must never throw into the page */
      }
    }

    // --- console.error / console.warn ---------------------------------------
    try {
      const con = w.console
      if (con) {
        for (const level of ['error', 'warn'] as const) {
          const orig = con[level].bind(con)
          con[level] = (...args: unknown[]): void => {
            try {
              orig(...args)
            } catch {
              /* original console threw — still record */
            }
            const errArg = args.find(isErrorLike) as Error | undefined
            record({
              kind: level === 'error' ? 'console.error' : 'console.warn',
              message: args.map(safeSerialize).join(' '),
              ...(errArg?.stack ? { stack: errArg.stack } : {}),
            })
          }
        }
      }
    } catch {
      /* console not wrappable — skip */
    }

    // --- uncaught errors + unhandled rejections ------------------------------
    try {
      w.addEventListener?.('error', (ev: unknown) => {
        // Script errors carry a string message (ErrorEvent); resource load
        // errors don't and are covered by the PerformanceObserver instead.
        const e = ev as { message?: unknown; error?: unknown }
        if (typeof e.message !== 'string' || !e.message) return
        const stack = isErrorLike(e.error) ? (e.error as Error).stack : undefined
        record({ kind: 'uncaught', message: e.message, ...(stack ? { stack } : {}) })
      })
      w.addEventListener?.('unhandledrejection', (ev: unknown) => {
        const reason = (ev as { reason?: unknown }).reason
        const stack = isErrorLike(reason) ? (reason as Error).stack : undefined
        record({
          kind: 'unhandledrejection',
          message: safeSerialize(reason),
          ...(stack ? { stack } : {}),
        })
      })
    } catch {
      /* event wiring failed — skip */
    }

    // --- fetch ---------------------------------------------------------------
    try {
      const origFetch = w.fetch
      if (typeof origFetch === 'function') {
        w.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
          const [input, init] = args
          let method = 'GET'
          let url = ''
          try {
            const req = input as { url?: unknown; method?: unknown }
            url = stripQuery(
              typeof input === 'object' && input !== null && 'url' in (input as object)
                ? req.url
                : input,
            )
            method = String(init?.method ?? req.method ?? 'GET').toUpperCase()
          } catch {
            /* metadata extraction is best-effort */
          }
          const start = nowMs()
          const result = origFetch.apply(this ?? w, args)
          try {
            result.then(
              (res: Response) => {
                if (res && typeof res.status === 'number' && res.status >= 400) {
                  record({
                    kind: 'network',
                    message: `${method} ${url} → ${res.status}`,
                    method, url, status: res.status,
                    duration_ms: Math.round(nowMs() - start),
                  })
                }
              },
              () => {
                record({
                  kind: 'network',
                  message: `${method} ${url} → network failure`,
                  method, url,
                  duration_ms: Math.round(nowMs() - start),
                })
              },
            )
          } catch {
            /* observation is best-effort; the caller's promise is untouched */
          }
          return result
        } as typeof fetch
      }
    } catch {
      /* fetch not wrappable — skip */
    }

    // --- XHR -----------------------------------------------------------------
    try {
      const X = w.XMLHttpRequest
      if (X?.prototype) {
        const origOpen = X.prototype.open
        const origSend = X.prototype.send
        const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>()
        X.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
          try {
            meta.set(this, {
              method: String(args[0] ?? 'GET').toUpperCase(),
              url: stripQuery(args[1]),
            })
          } catch {
            /* metadata is best-effort */
          }
          return (origOpen as (...a: unknown[]) => void).apply(this, args)
        } as typeof X.prototype.open
        X.prototype.send = function (this: XMLHttpRequest, ...args: unknown[]) {
          try {
            const m = meta.get(this)
            const start = nowMs()
            this.addEventListener('loadend', () => {
              try {
                const status = this.status
                if (status !== 0 && status < 400) return
                record({
                  kind: 'network',
                  message: `${m?.method ?? 'GET'} ${m?.url ?? ''} → ${status === 0 ? 'network failure' : status}`,
                  ...(m ? { method: m.method, url: m.url } : {}),
                  ...(status !== 0 ? { status } : {}),
                  duration_ms: Math.round(nowMs() - start),
                })
              } catch {
                /* observation only */
              }
            })
          } catch {
            /* observation only */
          }
          return (origSend as (...a: unknown[]) => void).apply(this, args)
        } as typeof X.prototype.send
      }
    } catch {
      /* XHR not wrappable — skip */
    }

    // --- resource failures the wrappers can't see (img/script/link…) ---------
    try {
      const PO = w.PerformanceObserver
      if (PO) {
        const po = new PO((list) => {
          try {
            for (const e of list.getEntries()) {
              const r = e as PerformanceResourceTiming & { responseStatus?: number }
              // fetch/XHR are covered (with status + method) by the wrappers.
              if (r.initiatorType === 'fetch' || r.initiatorType === 'xmlhttprequest') continue
              // responseStatus is 0 for opaque cross-origin resources — only
              // definite HTTP failures are recorded.
              if (typeof r.responseStatus !== 'number' || r.responseStatus < 400) continue
              record({
                kind: 'network',
                message: `${r.initiatorType} ${stripQuery(r.name)} → ${r.responseStatus}`,
                url: stripQuery(r.name),
                status: r.responseStatus,
                duration_ms: Math.round(r.duration),
              })
            }
          } catch {
            /* observation only */
          }
        })
        po.observe({ type: 'resource', buffered: true })
      }
    } catch {
      /* PerformanceObserver unavailable — skip */
    }

    // --- snapshot API for the background's capture-time read ------------------
    ;(w as unknown as Record<string, unknown>).__annotateCollector = {
      snapshot: (): Entry[] => JSON.parse(JSON.stringify(entries)) as Entry[],
    }
  } catch {
    /* install must never break the host page */
  }
}

// Auto-install when running as the real content script.
if (typeof window !== 'undefined') {
  installCollector(window as unknown as CollectorWindow)
}
