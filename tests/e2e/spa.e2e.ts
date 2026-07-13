import { test, expect, chromium } from '@playwright/test'
import type { Page, Worker } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'

// Resolve dist/ without node builtins (keeps the spec out of tsc's node-types
// dependency). import.meta.url → file URL; decode to survive spaces in the path.
const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const SPA = 'http://localhost:8788/spa.html'

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

// The main-world bridge (window.__annotateTestApi) is promise-based.
type TestApi = {
  __annotateTestApi: {
    pinBySelector(sel: string): Promise<boolean>
    pinBadgeCount(): Promise<number>
    currentPageNum(): Promise<number>
    currentUrl(): Promise<string>
    flush(): Promise<void>
  }
}

type AnnFile = {
  pages: {
    page_id: string
    url: string
    elements: { selector: string; text_excerpt: string }[]
  }[]
}

async function pinBadgeCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBadgeCount())
}
async function currentPageNum(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.currentPageNum())
}
async function currentUrl(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.currentUrl())
}

/** Poll a bridge predicate until true (or timeout). Returns whether it held. */
async function poll(fn: () => Promise<boolean>, timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return true
    await new Promise((r) => setTimeout(r, 150))
  }
  return false
}

// This is the E2E that would have caught BUG 1: the fixture's own MAIN-world
// pushState (page.click on its buttons) is invisible to an isolated-world
// history patch. With the Navigation-API + poll detection, the content script
// hears the route change, clears the old view's annotations, and — on returning
// to a seen route — restores them (URL-keyed continuity).
test('SPA route changes (main-world pushState) are detected; annotations hide on leave and restore on return', async () => {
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
    if (!sw) sw = (await ctx.waitForEvent('serviceworker')) as Worker
    sw.on('console', (m) => swLogs.push(`[sw] ${m.type()}: ${m.text()}`))

    const page = await ctx.newPage()
    await page.goto(SPA)
    await page.bringToFront()

    // --- start a session on the SPA (view A is the default view) -------------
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

    // --- view A: pin the metric card → exactly one badge rendered ------------
    await expect(page.locator('.metric-card')).toHaveCount(1)
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.metric-card')),
    ).toBe(true)
    expect(await pinBadgeCount(page)).toBe(1)
    expect(await currentPageNum(page)).toBe(1)

    // --- the PAGE navigates to view B via its OWN main-world pushState -------
    // page.click drives the fixture's button → history.pushState('/spa-view-b').
    // The OLD isolated-world monkey-patch could never observe this.
    await page.click('[data-testid="go-b"]')

    // Detection proof: the badge disappears AND a new page entry (page 2) is now
    // current. Poll because the Navigation API event → rebind is async.
    const leftA = await poll(
      async () => (await pinBadgeCount(page)) === 0 && (await currentPageNum(page)) === 2,
    )
    expect(
      leftA,
      `Route change to view B was not detected (badge stayed / page did not advance).\nSW logs:\n${swLogs.join('\n')}`,
    ).toBe(true)
    expect(await currentUrl(page)).toContain('/spa-view-b')
    // View B's DOM is live; view A's metric card is gone from the page.
    await expect(page.locator('.report-row')).toHaveCount(1)
    await expect(page.locator('.metric-card')).toHaveCount(0)

    // --- view B: pin the report row → one badge on this view -----------------
    expect(
      await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.report-row')),
    ).toBe(true)
    expect(await pinBadgeCount(page)).toBe(1)

    // --- back to view A via main-world pushState → RESTORE -------------------
    await page.click('[data-testid="go-a"]')

    const backOnA = await poll(
      async () =>
        (await currentPageNum(page)) === 1 &&
        (await pinBadgeCount(page)) === 1 &&
        (await currentUrl(page)).includes('/spa-view-a'),
    )
    expect(
      backOnA,
      `Returning to view A did not rebind/restore its annotation.\nSW logs:\n${swLogs.join('\n')}`,
    ).toBe(true)
    await expect(page.locator('.metric-card')).toHaveCount(1)
    await expect(page.locator('.report-row')).toHaveCount(0)

    // --- publish (dry run): two pages, correct urls, each resolves on its view
    await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())
    const zipB64 = await sw.evaluate(
      () => (globalThis as unknown as { publishDryRun: () => Promise<string> }).publishDryRun(),
    )
    const files = unzipSync(Uint8Array.from(atob(zipB64), (c) => c.charCodeAt(0)))
    const ann = JSON.parse(strFromU8(files['annotations.json']!)) as AnnFile

    expect(ann.pages.length).toBe(2)
    const pa = ann.pages.find((p) => p.url.endsWith('/spa-view-a'))
    const pb = ann.pages.find((p) => p.url.endsWith('/spa-view-b'))
    expect(pa, 'view A page present with /spa-view-a url').toBeTruthy()
    expect(pb, 'view B page present with /spa-view-b url').toBeTruthy()
    expect(pa!.elements.length).toBe(1)
    expect(pb!.elements.length).toBe(1)

    // Each page's exported selector resolves on ITS view. We're on view A now.
    for (const el of pa!.elements) {
      await expect(page.locator(el.selector), `view A selector: ${el.selector}`).toHaveCount(1)
    }
    // Flip to view B and resolve its selector there.
    await page.click('[data-testid="go-b"]')
    await poll(async () => (await currentUrl(page)).includes('/spa-view-b'))
    for (const el of pb!.elements) {
      const loc = page.locator(el.selector)
      await expect(loc, `view B selector: ${el.selector}`).toHaveCount(1)
      const excerpt = norm(el.text_excerpt).slice(0, 20)
      if (excerpt) expect(norm(await loc.first().innerText())).toContain(excerpt)
    }
  } finally {
    await ctx.close()
  }
})
