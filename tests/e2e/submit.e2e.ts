import { test, expect, chromium } from '@playwright/test'
import type { BrowserContext, Page, Worker } from '@playwright/test'

const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const FIXTURE = 'http://localhost:8788/testpage.html'
const API = 'http://localhost:8788'

const CONFIG = {
  apiBaseUrl: API,
  apiKey: 'orbiter_e2e_key',
  projectId: 'a1b2c3d4e5f6a1b2c3d4e5f6',
  projectName: 'E2E Project',
}

type TestApi = {
  __annotateTestApi: {
    pinBySelector(sel: string): Promise<boolean>
    addFloatingNote(vx: number, vy: number, text: string, priority?: 1 | 2 | 3): Promise<boolean>
    flush(): Promise<void>
  }
}

interface StubState {
  submissions: {
    projectId: string
    bundle: {
      schema_version: string
      session_id: string
      environment: { user_agent: string; extension_version: string } | null
      pages: {
        page_id: string
        url: string
        scroll: { x: number; y: number } | null
        screenshot: { file_key: string; url: string } | null
        notes: { text: string; priority?: number }[]
      }[]
    }
  }[]
  uploads: Record<string, number>
  authHeaders: string[]
}

async function resetStub(failNextSubmit = false): Promise<void> {
  await fetch(`${API}/__e2e/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ failNextSubmit }),
  })
}

async function stubState(): Promise<StubState> {
  return (await (await fetch(`${API}/__e2e/state`)).json()) as StubState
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

/** Start a session on the fixture tab, add a pin + prioritized note, wait for the auto-snapshot. */
async function annotateFixture(ctx: BrowserContext, sw: Worker, page: Page): Promise<void> {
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
      (window as unknown as TestApi).__annotateTestApi.addFloatingNote(6, 6, 'checkout button does nothing', 1),
    ),
  ).toBe(true)
  await page.evaluate(() => (window as unknown as TestApi).__annotateTestApi.flush())
  expect(await pollForScreenshot(sw, 8_000), 'auto-snapshot should land before submit').toBe(true)
}

test('submit delivers a v1.3 bundle to Orbiter; a failed submit queues and retries to success', async () => {
  await resetStub()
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

    // Seed the Orbiter connection exactly as the options page would store it.
    await sw.evaluate(async (config) => {
      await chrome.storage.local.set({ config })
    }, CONFIG)

    // --- happy path -----------------------------------------------------------
    const page = await ctx.newPage()
    await annotateFixture(ctx, sw, page)

    const popup = await ctx.newPage()
    await popup.goto(`chrome-extension://${extensionId}/src/popup/index.html`)
    // Per-send picker: pick the destination project (there is no silent default),
    // which is what enables the Send button.
    const picker = popup.locator('select.an-project')
    await expect(picker).toBeEnabled({ timeout: 15_000 })
    await picker.selectOption(CONFIG.projectId)
    const submitBtn = popup.getByRole('button', { name: /Send to Orbiter/ })
    await expect(submitBtn).toBeEnabled()
    await submitBtn.click()
    // The button's accessible name changes with its label — re-locate by the new text.
    await expect(
      popup.getByRole('button', { name: /Submitted — bug #000001/ }),
    ).toBeVisible({ timeout: 15_000 })

    const state = await stubState()
    expect(state.authHeaders).toContain(`Bearer ${CONFIG.apiKey}`)
    expect(state.submissions).toHaveLength(1)

    const { projectId, bundle } = state.submissions[0]!
    expect(projectId).toBe(CONFIG.projectId)
    expect(bundle.schema_version).toBe('1.3')
    expect(bundle.environment?.user_agent).toContain('Mozilla')
    expect(bundle.environment?.extension_version).toBe('0.3.0')

    const first = bundle.pages[0]!
    expect(first.page_id).toBe('page-01')
    expect(first.scroll).not.toBeNull()
    expect(first.screenshot).not.toBeNull()
    expect(first.screenshot!.url).toContain(`${API}/r2/`)
    expect(first.notes.map((n) => n.text)).toContain('checkout button does nothing')
    expect(JSON.stringify(bundle)).not.toContain('base64,') // R2 path carries refs, not pixels

    // The PNG really landed on the R2 sink.
    const uploadSizes = Object.values(state.uploads)
    expect(uploadSizes).toHaveLength(1)
    expect(uploadSizes[0]!).toBeGreaterThan(1_000)

    // Session ended after a successful submit.
    expect(await sw.evaluate(async () => !(await chrome.storage.local.get('session')).session)).toBe(true)
    await popup.close()

    // --- failure → outbox → retry drains ---------------------------------------
    await resetStub(true) // next intake POST answers 503

    await annotateFixture(ctx, sw, page)
    const popup2 = await ctx.newPage()
    await popup2.goto(`chrome-extension://${extensionId}/src/popup/index.html`)
    const picker2 = popup2.locator('select.an-project')
    await expect(picker2).toBeEnabled({ timeout: 15_000 })
    await picker2.selectOption(CONFIG.projectId)
    const submitBtn2 = popup2.getByRole('button', { name: /Send to Orbiter/ })
    await expect(submitBtn2).toBeEnabled()
    await submitBtn2.click()
    await expect(popup2.getByRole('button', { name: /Queued/ })).toBeVisible({ timeout: 15_000 })

    const queued = await sw.evaluate(async () => {
      const { outbox } = await chrome.storage.local.get('outbox')
      return outbox as
        | { state: string; attempts: number; uploaded: Record<string, unknown>; sessionSnapshot: { id: string } }
        | undefined
    })
    expect(queued?.state).toBe('queued')
    expect(queued?.attempts).toBe(1)
    // The screenshot upload succeeded before the failed POST — resume state kept.
    expect(Object.keys(queued?.uploaded ?? {})).toHaveLength(1)
    const queuedSessionId = queued!.sessionSnapshot.id
    await popup2.close()

    // --- a new submit must NOT overwrite the queued report (data-loss guard) ---
    // Annotate a fresh session while report A is queued.
    await annotateFixture(ctx, sw, page)
    const popup3 = await ctx.newPage()
    await popup3.goto(`chrome-extension://${extensionId}/src/popup/index.html`)
    // UX: the submit button is disabled while a report is queued, and the
    // queued report's recovery controls are shown instead.
    await expect(popup3.getByRole('button', { name: /Send to Orbiter/ })).toBeDisabled({ timeout: 15_000 })
    await expect(popup3.getByRole('button', { name: /Download as zip/ })).toBeVisible()
    await popup3.close()
    // Defense in depth: handleSubmit itself refuses (even if the button weren't
    // disabled) and leaves report A untouched — this is the real data-loss guard.
    const refusal = await sw.evaluate(() =>
      (globalThis as unknown as { submitForTest: () => Promise<{ ok: boolean; error?: string }> }).submitForTest(),
    )
    expect(refusal.ok).toBe(false)
    expect(refusal.error).toMatch(/previous report is still waiting/)
    const slot = await sw.evaluate(async () => {
      const { outbox } = await chrome.storage.local.get('outbox')
      return outbox as { sessionSnapshot: { id: string } } | undefined
    })
    expect(slot?.sessionSnapshot.id).toBe(queuedSessionId) // A preserved, not clobbered
    // The refused session is still live (recoverable), and no bug was filed for it.
    expect(await sw.evaluate(async () => !!(await chrome.storage.local.get('session')).session)).toBe(true)
    expect((await stubState()).submissions).toHaveLength(0)
    // Discard the refused live session so it can't interfere with the drain.
    await sw.evaluate(() =>
      (globalThis as unknown as { discardForTest: () => Promise<void> }).discardForTest(),
    )

    // The self-driving heartbeat only retries once the backoff nextAt is due; the
    // first failure scheduled it ~1min out, so simulate that elapsing, then fire
    // the retry through the production (isDue-gated) path — alarms have a ≥30s floor.
    await sw.evaluate(async () => {
      const { outbox } = await chrome.storage.local.get('outbox')
      const job = outbox as { nextAt: number | null } | undefined
      if (job) {
        job.nextAt = Date.now() - 1
        await chrome.storage.local.set({ outbox: job })
      }
    })
    await sw.evaluate(() =>
      (globalThis as unknown as { retryOutboxNow: () => Promise<void> }).retryOutboxNow(),
    )

    const after = await stubState()
    expect(after.submissions).toHaveLength(1)
    expect(after.submissions[0]!.bundle.pages[0]!.notes[0]!.text).toBe('checkout button does nothing')
    // Outbox drained; badge flow already cleared the job.
    expect(await sw.evaluate(async () => !(await chrome.storage.local.get('outbox')).outbox)).toBe(true)
  } finally {
    await ctx.close()
  }
})
