// Opt-in LIVE demo spec: drives the real extension against a real Orbiter
// server (not the serve.mjs stub). Skipped unless ORBITER_LIVE_URL is set.
//
//   ORBITER_LIVE_URL=http://localhost:3100 \
//   ORBITER_LIVE_KEY=orbiter_… \
//   ORBITER_LIVE_PROJECT=<projectId> \
//   npx playwright test tests/e2e/live-orbiter.e2e.ts
//
// See the Orbiter repo's docs for the full runbook (memory Mongo + seed).
import { test, expect, chromium } from '@playwright/test'
import type { Worker } from '@playwright/test'

const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const FIXTURE = 'http://localhost:8788/testpage.html'

const LIVE_URL = process.env.ORBITER_LIVE_URL
const LIVE_KEY = process.env.ORBITER_LIVE_KEY
const LIVE_PROJECT = process.env.ORBITER_LIVE_PROJECT

type TestApi = {
  __annotateTestApi: {
    pinBySelector(sel: string): Promise<boolean>
    addFloatingNote(vx: number, vy: number, text: string, priority?: 1 | 2 | 3): Promise<boolean>
    flush(): Promise<void>
  }
}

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

test('LIVE: a real annotation session becomes an Orbiter bug ticket', async () => {
  test.skip(!LIVE_URL || !LIVE_KEY || !LIVE_PROJECT, 'set ORBITER_LIVE_URL/KEY/PROJECT to run')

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
    let [sw] = ctx.serviceWorkers()
    if (!sw) sw = await ctx.waitForEvent('serviceworker')
    const extensionId = new URL(sw.url()).host

    await sw.evaluate(
      async (config) => {
        await chrome.storage.local.set({ config })
      },
      {
        apiBaseUrl: LIVE_URL!,
        apiKey: LIVE_KEY!,
        projectId: LIVE_PROJECT!,
        projectName: 'Live Demo',
      },
    )

    const page = await ctx.newPage()
    await page.goto(FIXTURE)
    await page.bringToFront()
    await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'http://localhost:8788/*' })
      await (globalThis as unknown as { startSessionForTab: (i: number) => Promise<void> })
        .startSessionForTab(tabs[0]!.id!)
    })
    await page.waitForSelector('[data-annotate-root]', { state: 'attached', timeout: 15_000 })
    await page.waitForFunction(
      () => !!(window as unknown as Partial<TestApi>).__annotateTestApi,
      undefined,
      { timeout: 15_000 },
    )

    expect(await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.pinBySelector('.cta'))).toBe(true)
    expect(
      await page.evaluate(() =>
        (window as unknown as TestApi).__annotateTestApi.addFloatingNote(
          6,
          6,
          'live demo: checkout button does nothing when clicked',
          1,
        ),
      ),
    ).toBe(true)
    await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())
    expect(await pollForScreenshot(sw, 8_000)).toBe(true)

    // v1.6 round-trip, extension half: the MAIN-world collector + capture-time
    // stamping must have populated the diagnostics the Orbiter ticket renders —
    // the fixture's build-sha meta, its document_start console.error, and the
    // URL-derived environment. Unit tests mock the collector, so a real browser
    // is the only place this collection is exercised. (Orbiter asserts the
    // *rendered* Console/Environment block on its own side.)
    const diag = await sw.evaluate(async () => {
      const { session } = await chrome.storage.local.get('session')
      const pages = (
        session as
          | {
              pages?: Array<{
                environment?: string | null
                build?: { sha: string | null } | null
                console_log?: Array<{ message?: string }> | null
              }>
            }
          | undefined
      )?.pages
      const p = pages?.[pages.length - 1]
      return {
        environment: p?.environment ?? null,
        buildSha: p?.build?.sha ?? null,
        consoleMessages: (p?.console_log ?? []).map((e) => e.message ?? ''),
      }
    })
    expect(diag.environment).toBe('local')
    expect(diag.buildSha).toBe('e2ebuildsha1234567')
    expect(diag.consoleMessages.some((m) => m.includes('payment widget failed to mount'))).toBe(true)

    const popup = await ctx.newPage()
    await popup.goto(`chrome-extension://${extensionId}/src/popup/index.html`)
    // Per-send picker: choose the destination project (fetched live from the
    // key's accessible projects), which enables Send.
    const picker = popup.locator('select.an-project')
    await expect(picker).toBeEnabled({ timeout: 30_000 })
    await picker.selectOption(LIVE_PROJECT!)
    const submitBtn = popup.getByRole('button', { name: /Send to Orbiter/ })
    await expect(submitBtn).toBeEnabled()
    await submitBtn.click()
    // Real server: dev-mode compile + Mongo writes can take a moment. Accept both
    // server shapes: an enrichment-era server that mints a bug immediately
    // ("Submitted — bug #…") and a review-inbox server that holds the report for
    // triage ("Submitted for review"). Orbiter's current pipeline is review-first.
    await expect(
      popup.getByRole('button', { name: /Submitted (for review|— bug #)/ }),
    ).toBeVisible({
      timeout: 60_000,
    })

    // Session ended after the successful live submit.
    expect(await sw.evaluate(async () => !(await chrome.storage.local.get('session')).session)).toBe(true)
  } finally {
    await ctx.close()
  }
})
