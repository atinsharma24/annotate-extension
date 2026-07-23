import { test, expect, chromium } from '@playwright/test'
import type { Worker } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

// Resolve dist/ without node builtins (keeps the spec out of tsc's node-types
// dependency). import.meta.url → file URL; decode to survive spaces in the path.
const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const FIXTURE = 'http://localhost:8788/testpage.html'

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

// v1.2 auto-snapshot proof: poll the SW's stored session until the CURRENT page
// (last entry) carries a screenshot. The content script schedules the capture
// itself (1500ms debounce after the last annotation mutation) — there is no
// explicit captureForTab call anymore. Reading chrome.storage.local directly
// keeps the assertion on the real, background-owned capture artifact.
async function pollForScreenshot(sw: Worker, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const has = await sw.evaluate(async () => {
      const { session } = await chrome.storage.local.get('session')
      const pages = (session as { pages?: { screenshot: string | null }[] } | undefined)?.pages
      if (!pages || pages.length === 0) return false
      const last = pages[pages.length - 1]
      return !!last && last.screenshot != null
    })
    if (has) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

// The main-world bridge (window.__annotateTestApi) is promise-based.
type TestApi = {
  __annotateTestApi: {
    pinBySelector(sel: string): Promise<boolean>
    addFloatingNote(vx: number, vy: number, text: string, priority?: 1 | 2 | 3): Promise<boolean>
    addElementNote(pinId: string, text: string): Promise<boolean>
    drawRect(x1: number, y1: number, x2: number, y2: number): Promise<boolean>
    getToolbarVisible(): Promise<boolean>
    pinBadgeCount(): Promise<number>
    undo(): Promise<boolean>
    flush(): Promise<void>
  }
}

test('annotate → capture → publish produces a valid, re-resolvable bundle (KR1)', async () => {
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })

  try {
    // --- locate the MV3 service worker (background) --------------------------
    let [sw] = ctx.serviceWorkers()
    if (!sw) sw = await ctx.waitForEvent('serviceworker')

    const page = await ctx.newPage()
    await page.goto(FIXTURE)
    await page.bringToFront()

    // --- start a session + inject the content script via the SW E2E hook -----
    const tabId = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'http://localhost:8788/*' })
      const id = tabs[0]!.id!
      await (globalThis as unknown as { startSessionForTab: (i: number) => Promise<void> })
        .startSessionForTab(id)
      return id
    })
    expect(typeof tabId).toBe('number')

    // Injection is async — wait for the overlay AND the bridged test API.
    await page.waitForSelector('[data-annotate-root]', { state: 'attached', timeout: 15_000 })
    await page.waitForFunction(
      () => !!(window as unknown as Partial<TestApi>).__annotateTestApi,
      undefined,
      { timeout: 15_000 },
    )

    // --- drive the real controllers -----------------------------------------
    // v1.6: fire a console.error NOW (post-injection) so the note committed
    // below is stamped with errors_in_last_10s >= 1 — this exercises the full
    // path: MAIN-world console wrap → collector entry event → isolated-world
    // counter → note stamp.
    await page.evaluate(() => console.error('e2e live error: while annotating'))

    // Floating note first, at an empty top-left spot (no pin there yet). v1.5:
    // give it priority 2 so we can assert P2 end-to-end through the bundle.
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.addFloatingNote(6, 6, 'feels cramped here', 2)),
    ).toBe(true)

    // Stable class (hashed class must NOT leak into the selector).
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.cta'))).toBe(true)
    // data-testid strategy.
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('[data-testid="checkout"]'))).toBe(true)
    // Stable id strategy.
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('#pricing-header'))).toBe(true)
    // Same-class list item → nth-child structural fallback.
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.plan-feature:nth-of-type(2)'))).toBe(true)

    // Draw a shape (v1.1 shapes-first): a rect near the top of the page.
    expect(
      await page.evaluate(() =>
        (window as unknown as TestApi).__annotateTestApi.drawRect(40, 40, 180, 120),
      ),
    ).toBe(true)

    // Scroll down and pin something below the fold.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await page.waitForTimeout(150)
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.faq-cta'))).toBe(true)

    // --- v1.5 last-annotation undo ------------------------------------------
    // Pin a throwaway element, then undo it via the real toolbar event path.
    // The live badge count must return to baseline AND the bundle must exclude
    // it (all pins here land on the one page, so exported element count == pins).
    const baselinePins = await page.evaluate(() =>
      (window as unknown as TestApi).__annotateTestApi.pinBadgeCount(),
    )
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.brand'))).toBe(true)
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBadgeCount()),
    ).toBe(baselinePins + 1)
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.undo())).toBe(true)
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBadgeCount()),
    ).toBe(baselinePins)

    // Persist the in-memory page entry so annotations are in storage even before
    // the auto-snapshot fires (the auto path flushes again on its own).
    await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())

    // --- v1.2 auto-snapshot: NO explicit capture ----------------------------
    // The content script scheduled an auto-capture after the last annotation
    // mutation above (1500ms debounce → real CAPTURE_PAGE path). Prove it end-to-
    // end by polling the SW's stored session for a screenshot on the current page.
    const captured = await pollForScreenshot(sw, 8_000)
    expect(captured, 'auto-snapshot should capture the current page within ~8s').toBe(true)

    // HIDE_CHROME → SHOW_CHROME handshake (run inside capturePage) restored the toolbar.
    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.getToolbarVisible())).toBe(true)

    // --- publish (dry run) → unzip in-test -----------------------------------
    const zipB64 = await sw.evaluate(
      () => (globalThis as unknown as { publishDryRun: () => Promise<string> }).publishDryRun(),
    )
    const files = unzipSync(Uint8Array.from(atob(zipB64), (c) => c.charCodeAt(0)))

    // Bundle layout.
    expect(files['manifest.json']).toBeTruthy()
    expect(files['annotations.json']).toBeTruthy()
    expect(files['notes.md']).toBeTruthy()
    expect(files['screenshots/page-01.png']).toBeTruthy()
    expect(files['screenshots/page-01.png']!.length).toBeGreaterThan(1000)

    const ann = JSON.parse(strFromU8(files['annotations.json']!)) as {
      schema_version: string
      pages: {
        build: { sha: string | null; source: string | null } | null
        environment: string | null
        console_log: { kind: string; message: string }[] | null
        elements: { selector: string; text_excerpt: string }[]
        drawings: { type: string; points: [number, number][] }[]
        notes: { text: string; priority?: number; errors_in_last_10s?: number }[]
      }[]
    }
    expect(ann.schema_version).toBe('1.3')

    // --- v1.6 context: build identity, environment, console_log --------------
    const page01 = ann.pages[0]!
    expect(page01.build).toEqual({ sha: 'e2ebuildsha1234567', source: 'meta' })
    expect(page01.environment).toBe('local')
    expect(Array.isArray(page01.console_log), 'console_log should be populated').toBe(true)
    const messages = page01.console_log!.map((e) => e.message)
    expect(messages.some((m) => m.includes('e2e fixture error'))).toBe(true)
    expect(messages.some((m) => m.includes('e2e live error'))).toBe(true)

    const allElements = ann.pages.flatMap((p) => p.elements)
    expect(allElements.length).toBeGreaterThanOrEqual(5)
    // v1.5 undo: the throwaway .brand pin was undone, so the exported element
    // count equals the pre-throwaway baseline (all pins live on the one page).
    expect(allElements.length).toBe(baselinePins)

    // v1.5 priority: the floating note carries P2 through the JSON bundle.
    const allNotes = ann.pages.flatMap((p) => p.notes)
    const cramped = allNotes.find((n) => n.text.includes('feels cramped'))
    expect(cramped, 'the floating note should be in the bundle').toBeTruthy()
    expect(cramped!.priority).toBe(2)
    // v1.6: the live error fired < 10s before the note was committed.
    expect(cramped!.errors_in_last_10s).toBeGreaterThanOrEqual(1)

    // v1.1: the rect we drew exports as a 2-point 'rect' drawing.
    const allDrawings = ann.pages.flatMap((p) => p.drawings)
    const rect = allDrawings.find((d) => d.type === 'rect')
    expect(rect, 'exported bundle should contain a rect drawing').toBeTruthy()
    expect(rect!.points).toHaveLength(2)

    // --- KR1: every exported selector re-resolves to exactly one node --------
    for (const p of ann.pages) {
      for (const el of p.elements) {
        // Hashed class must never leak into a stored selector.
        expect(el.selector).not.toContain('css-x9k2')

        const loc = page.locator(el.selector)
        await expect(loc, `selector should resolve uniquely: ${el.selector}`).toHaveCount(1)

        const excerpt = norm(el.text_excerpt).slice(0, 40)
        if (excerpt) {
          const actual = norm(await loc.first().innerText())
          expect(actual, `text_excerpt should match live node for ${el.selector}`).toContain(excerpt)
        }
      }
    }

    // Floating note surfaced in notes.md.
    const notesMd = strFromU8(files['notes.md']!)
    expect(notesMd).toContain('feels cramped here')
    // v1.5 priority: a "## Priorities" summary section plus the inline [P2] tag.
    expect(notesMd).toContain('## Priorities')
    expect(notesMd).toContain('[P2]')
    // v1.6: page header context line (short sha · environment · error count).
    expect(notesMd).toContain('build e2ebuil · local ·')

    // v1.6: bundle manifest routes downstream agents without annotations.json.
    const bundleManifest = JSON.parse(strFromU8(files['manifest.json']!)) as {
      source: string
      pages: { page_id: string; environment: string | null; build_sha: string | null; error_count: number }[]
    }
    expect(bundleManifest.source).toBe('extension')
    expect(bundleManifest.pages[0]).toMatchObject({
      page_id: 'page-01',
      environment: 'local',
      build_sha: 'e2ebuildsha1234567',
    })
    expect(bundleManifest.pages[0]!.error_count).toBeGreaterThanOrEqual(2)
  } finally {
    await ctx.close()
  }
})
