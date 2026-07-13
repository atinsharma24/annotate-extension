import { test, expect, chromium } from '@playwright/test'
import type { Page, Worker } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

// Resolve dist/ without node builtins (keeps the spec out of tsc's node-types
// dependency). import.meta.url → file URL; decode to survive spaces in the path.
const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const PAGE1 = 'http://localhost:8788/testpage.html'
const PAGE2 = 'http://localhost:8788/page2.html'

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

// The main-world bridge (window.__annotateTestApi) is promise-based.
type TestApi = {
  __annotateTestApi: {
    pinBySelector(sel: string): Promise<boolean>
    getToolbarVisible(): Promise<boolean>
    flush(): Promise<void>
  }
}

type AnnFile = {
  schema_version: string
  pages: {
    page_id: string
    url: string
    screenshot: string | null
    elements: { selector: string; text_excerpt: string }[]
  }[]
}

/**
 * Poll for the annotation overlay to (re)appear on `page`. After a REAL
 * navigation (page.goto) the whole document is replaced, so the toolbar only
 * comes back if the background's tabs.onUpdated('complete') listener re-injects
 * the content script into the freshly-loaded page. This is the exact mechanism
 * the user doubted ("no persistence, can't keep browsing"), so we poll it
 * explicitly instead of trusting a single waitForSelector.
 */
async function waitForOverlay(page: Page, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const count = await page.locator('[data-annotate-root]').count().catch(() => 0)
    if (count > 0) return true
    await page.waitForTimeout(250)
  }
  return false
}

// Re-establish the MAIN-world test bridge + wait for it to be reachable. The
// isolated-world content script re-injects itself on navigation, but the
// MAIN-world window.__annotateTestApi shim does not survive a document swap, so
// the SW must re-inject it via the installBridgeForTab E2E hook.
async function installBridge(sw: Worker, page: Page, tabId: number): Promise<void> {
  await sw.evaluate(
    (id) =>
      (globalThis as unknown as { installBridgeForTab: (i: number) => Promise<void> })
        .installBridgeForTab(id),
    tabId,
  )
  await page.waitForFunction(
    () => !!(window as unknown as Partial<TestApi>).__annotateTestApi,
    undefined,
    { timeout: 15_000 },
  )
  // The isolated-world CustomEvent handler (installTestApi) attaches at the end
  // of the content script's async main(); give it a beat past overlay-mount so
  // the first bridged call isn't dropped.
  await page.waitForTimeout(150)
}

/** Poll until the annotation overlay host is GONE from `page`. */
async function waitForOverlayGone(page: Page, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const count = await page.locator('[data-annotate-root]').count().catch(() => 1)
    if (count === 0) return true
    await page.waitForTimeout(100)
  }
  return false
}

test('reopen after discard: overlay tears down on background discard, re-mounts on reopen (injection-guard reset)', async () => {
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

  const swLogs: string[] = []
  try {
    let [sw] = ctx.serviceWorkers()
    if (!sw) sw = await ctx.waitForEvent('serviceworker')
    sw.on('console', (m) => swLogs.push(`[sw] ${m.type()}: ${m.text()}`))

    const page = await ctx.newPage()
    await page.goto(PAGE1)
    await page.bringToFront()

    // --- start a session + pin an element ----------------------------------
    const tabId = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'http://localhost:8788/*' })
      const id = tabs[0]!.id!
      await (globalThis as unknown as { startSessionForTab: (i: number) => Promise<void> })
        .startSessionForTab(id)
      return id
    })
    expect(typeof tabId).toBe('number')

    await page.waitForSelector('[data-annotate-root]', { state: 'attached', timeout: 15_000 })
    await page.waitForFunction(
      () => !!(window as unknown as Partial<TestApi>).__annotateTestApi,
      undefined,
      { timeout: 15_000 },
    )
    await page.waitForTimeout(150) // let the isolated-world test handler attach

    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.cta')),
    ).toBe(true)

    // --- DISCARD via the background (popup-equivalent path, no sender tab) ---
    // This exercises the SESSION_ENDED broadcast: the content script must tear
    // down its overlay even though the discard did NOT originate from its own
    // toolbar. Without the broadcast the overlay would linger on a dead session.
    await sw.evaluate(() =>
      (globalThis as unknown as { discardForTest: () => Promise<void> }).discardForTest(),
    )

    const gone = await waitForOverlayGone(page, 5_000)
    expect(
      gone,
      `Overlay did not tear down after a background-initiated discard — SESSION_ENDED not handled.\nSW logs:\n${swLogs.join('\n')}`,
    ).toBe(true)

    // --- reopen in the SAME tab (no navigation) ----------------------------
    // Re-mounting only works if teardown() reset window.__annotateInjected = false;
    // otherwise the double-injection guard would swallow the re-injection and the
    // overlay would never come back.
    await sw.evaluate(
      (id) =>
        (globalThis as unknown as { startSessionForTab: (i: number) => Promise<void> })
          .startSessionForTab(id),
      tabId,
    )

    const reappeared = await waitForOverlay(page, 10_000)
    expect(
      reappeared,
      `Overlay did not re-mount after reopen — injection guard was not reset.\nSW logs:\n${swLogs.join('\n')}`,
    ).toBe(true)

    // startSessionForTab re-injects the MAIN-world bridge; wait for the isolated
    // handler to re-attach, then prove annotation works again on the fresh session.
    await page.waitForFunction(
      () => !!(window as unknown as Partial<TestApi>).__annotateTestApi,
      undefined,
      { timeout: 15_000 },
    )
    await page.waitForTimeout(150)

    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.cta')),
      'pinBySelector should work again after reopen',
    ).toBe(true)
  } finally {
    await ctx.close()
  }
})

test('multi-page journey: navigation re-injection + one cross-page bundle (KR persistence)', async () => {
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

  // Collect SW + page diagnostics so a genuine re-injection failure is
  // debuggable instead of just a bare timeout.
  const swLogs: string[] = []
  const pageLogs: string[] = []

  try {
    let [sw] = ctx.serviceWorkers()
    if (!sw) sw = await ctx.waitForEvent('serviceworker')
    sw.on('console', (m) => swLogs.push(`[sw] ${m.type()}: ${m.text()}`))

    const page = await ctx.newPage()
    page.on('console', (m) => pageLogs.push(`[page] ${m.type()}: ${m.text()}`))
    await page.goto(PAGE1)
    await page.bringToFront()

    // --- start a session on page 1 -----------------------------------------
    const tabId = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'http://localhost:8788/*' })
      const id = tabs[0]!.id!
      await (globalThis as unknown as { startSessionForTab: (i: number) => Promise<void> })
        .startSessionForTab(id)
      return id
    })
    expect(typeof tabId).toBe('number')

    await page.waitForSelector('[data-annotate-root]', { state: 'attached', timeout: 15_000 })
    await page.waitForFunction(
      () => !!(window as unknown as Partial<TestApi>).__annotateTestApi,
      undefined,
      { timeout: 15_000 },
    )

    // Pin the stable-class CTA on page 1, persist, capture.
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.cta')),
    ).toBe(true)
    await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())
    await sw.evaluate(
      (id) => (globalThis as unknown as { captureForTab: (i: number) => Promise<void> }).captureForTab(id),
      tabId,
    )

    // --- REAL navigation to page 2 -----------------------------------------
    // This is the crux of the user's report: after a full page load, does the
    // toolbar come back and keep annotating into the SAME session?
    await page.goto(PAGE2)
    await page.bringToFront()

    const reappeared = await waitForOverlay(page, 10_000)
    expect(
      reappeared,
      `Toolbar did not re-appear after navigating to page 2 — re-injection failed.\nSW logs:\n${swLogs.join('\n')}\nPage logs:\n${pageLogs.join('\n')}`,
    ).toBe(true)

    // MAIN world is fresh after the document swap — re-inject the bridge.
    await installBridge(sw, page, tabId)

    // Pin the form's submit button on page 2, persist, capture.
    expect(
      await page.evaluate(() =>
        (window as unknown as TestApi).__annotateTestApi.pinBySelector('[data-testid="submit"]'),
      ),
    ).toBe(true)
    await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())
    await sw.evaluate(
      (id) => (globalThis as unknown as { captureForTab: (i: number) => Promise<void> }).captureForTab(id),
      tabId,
    )

    // --- publish (dry run): ONE bundle spanning both pages ------------------
    const zipB64 = await sw.evaluate(
      () => (globalThis as unknown as { publishDryRun: () => Promise<string> }).publishDryRun(),
    )
    const files = unzipSync(Uint8Array.from(atob(zipB64), (c) => c.charCodeAt(0)))
    const ann = JSON.parse(strFromU8(files['annotations.json']!)) as AnnFile

    // Two pages accumulated into one session across a real navigation.
    expect(ann.pages.length).toBe(2)
    const p1 = ann.pages.find((p) => p.url.endsWith('/testpage.html'))
    const p2 = ann.pages.find((p) => p.url.endsWith('/page2.html'))
    expect(p1, 'page-01 (testpage.html) present').toBeTruthy()
    expect(p2, 'page-02 (page2.html) present').toBeTruthy()
    expect(p1!.page_id).toBe('page-01')
    expect(p2!.page_id).toBe('page-02')

    // Both pages carry real screenshots in the zip.
    expect(files['screenshots/page-01.png']).toBeTruthy()
    expect(files['screenshots/page-02.png']).toBeTruthy()
    expect(files['screenshots/page-01.png']!.length).toBeGreaterThan(1000)
    expect(files['screenshots/page-02.png']!.length).toBeGreaterThan(1000)

    // Each page captured its own annotation.
    expect(p1!.elements.length).toBeGreaterThanOrEqual(1)
    expect(p2!.elements.length).toBeGreaterThanOrEqual(1)

    // --- page-02 selectors re-resolve on page 2 (current page) --------------
    for (const el of p2!.elements) {
      const loc = page.locator(el.selector)
      await expect(loc, `page-02 selector should resolve on page2: ${el.selector}`).toHaveCount(1)
      const excerpt = norm(el.text_excerpt).slice(0, 40)
      if (excerpt) {
        expect(norm(await loc.first().innerText())).toContain(excerpt)
      }
    }

    // --- "keep browsing / come back": navigate BACK to page 1 --------------
    // v1.4 URL-keyed continuity: returning to a seen URL REBINDS to its existing
    // entry (page-01), it does NOT fork a new page-03. page-01's annotation is
    // restored, so the bundle still holds exactly the two annotated pages.
    await page.goto(PAGE1)
    await page.bringToFront()
    const reappeared3 = await waitForOverlay(page, 10_000)
    expect(
      reappeared3,
      `Toolbar did not re-appear on the third navigation.\nSW logs:\n${swLogs.join('\n')}`,
    ).toBe(true)

    // page-01 selectors re-resolve now that we're back on testpage.html.
    for (const el of p1!.elements) {
      const loc = page.locator(el.selector)
      await expect(loc, `page-01 selector should resolve on testpage: ${el.selector}`).toHaveCount(1)
      const excerpt = norm(el.text_excerpt).slice(0, 40)
      if (excerpt) {
        expect(norm(await loc.first().innerText())).toContain(excerpt)
      }
    }

    // --- publish again: still exactly the two pages ------------------------
    // Because the revisit rebound to page-01 (not a new page-03), the bundle is
    // unchanged: two annotated pages, page-01 + page-02, nothing forked.
    const zipB64b = await sw.evaluate(
      () => (globalThis as unknown as { publishDryRun: () => Promise<string> }).publishDryRun(),
    )
    const filesB = unzipSync(Uint8Array.from(atob(zipB64b), (c) => c.charCodeAt(0)))
    const annB = JSON.parse(strFromU8(filesB['annotations.json']!)) as AnnFile

    // Still exactly the two annotated pages — the revisit rebound, no page-03.
    expect(annB.pages.length).toBe(2)
    expect(annB.pages.every((p) => p.elements.length > 0 || p.screenshot !== null)).toBe(true)
    expect(annB.pages.some((p) => p.page_id === 'page-03')).toBe(false)
  } finally {
    await ctx.close()
  }
})
