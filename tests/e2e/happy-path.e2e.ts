import { test, expect, chromium } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

// Resolve dist/ without node builtins (keeps the spec out of tsc's node-types
// dependency). import.meta.url → file URL; decode to survive spaces in the path.
const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const FIXTURE = 'http://localhost:8788/testpage.html'

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

// The main-world bridge (window.__annotateTestApi) is promise-based.
type TestApi = {
  __annotateTestApi: {
    pinBySelector(sel: string): Promise<boolean>
    addFloatingNote(vx: number, vy: number, text: string): Promise<boolean>
    addElementNote(pinId: string, text: string): Promise<boolean>
    drawRect(x1: number, y1: number, x2: number, y2: number): Promise<boolean>
    getToolbarVisible(): Promise<boolean>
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
    // Floating note first, at an empty top-left spot (no pin there yet).
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.addFloatingNote(6, 6, 'feels cramped here')),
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

    // Persist the in-memory page entry (mirrors onCapture's pre-capture flush).
    await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())

    // --- capture via the SW hook (real CAPTURE_PAGE path) --------------------
    await sw.evaluate(
      (id) => (globalThis as unknown as { captureForTab: (i: number) => Promise<void> }).captureForTab(id),
      tabId,
    )

    // HIDE_CHROME → SHOW_CHROME handshake restored the toolbar.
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
        elements: { selector: string; text_excerpt: string }[]
        drawings: { type: string; points: [number, number][] }[]
      }[]
    }
    expect(ann.schema_version).toBe('1.1')

    const allElements = ann.pages.flatMap((p) => p.elements)
    expect(allElements.length).toBeGreaterThanOrEqual(5)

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
    expect(strFromU8(files['notes.md']!)).toContain('feels cramped here')
  } finally {
    await ctx.close()
  }
})
