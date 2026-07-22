// QA sweep: exercises annotation-engine checklist items the other specs don't,
// captures screenshots for visual review, asserts the stored metadata shape,
// and decodes the real publish bundle. Track A (no backend).
//
// Screenshots + the base64 bundle are written to SHOTS for out-of-band review.
import { test, expect, chromium } from '@playwright/test'
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'fs'

const DIST = decodeURIComponent(new URL('../../dist-e2e', import.meta.url).pathname)
const FIXTURE = 'http://localhost:8788/testpage.html'
// Review artifacts land in Playwright's gitignored test-results dir, not a
// machine-specific path — so the spec is reproducible on any checkout / CI.
const SHOTS = decodeURIComponent(new URL('../../test-results/qa-shots', import.meta.url).pathname)

type Api = {
  pinBySelector(sel: string): Promise<boolean>
  addFloatingNote(vx: number, vy: number, text: string, priority?: 1 | 2 | 3): Promise<boolean>
  drawRect(x1: number, y1: number, x2: number, y2: number): Promise<boolean>
  undo(): Promise<boolean>
  pinBadgeCount(): Promise<number>
  flush(): Promise<void>
}
function launch(): Promise<BrowserContext> {
  return chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })
}

async function swOf(ctx: BrowserContext): Promise<Worker> {
  let [sw] = ctx.serviceWorkers()
  if (!sw) sw = await ctx.waitForEvent('serviceworker')
  return sw
}

async function startSession(ctx: BrowserContext, sw: Worker): Promise<Page> {
  const page = await ctx.newPage()
  await page.goto(FIXTURE)
  await page.bringToFront()
  await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'http://localhost:8788/*' })
    await (globalThis as unknown as { startSessionForTab: (i: number) => Promise<void> }).startSessionForTab(
      tabs[0]!.id!,
    )
  })
  await page.waitForSelector('[data-annotate-root]', { state: 'attached', timeout: 15_000 })
  await page.waitForFunction(
    () => !!(window as unknown as { __annotateTestApi?: unknown }).__annotateTestApi,
    undefined,
    { timeout: 15_000 },
  )
  return page
}

test('QA sweep: manifest, overlay isolation, annotation engine, metadata, bundle', async () => {
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await launch()
  try {
    const sw = await swOf(ctx)

    // ---- §1 manifest -------------------------------------------------------
    const manifest = await sw.evaluate(() => chrome.runtime.getManifest())
    expect(manifest.version).toBe('0.2.0')
    expect(new Set(manifest.permissions)).toEqual(
      new Set(['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'downloads', 'tabs', 'alarms']),
    )
    expect(manifest.host_permissions).toEqual(['<all_urls>'])
    expect((manifest as { options_ui?: { open_in_tab?: boolean } }).options_ui?.open_in_tab).toBe(true)

    const page = await startSession(ctx, sw)

    // ---- §4.1 overlay isolation: one closed-shadow host --------------------
    const overlay = await page.evaluate(() => {
      const hosts = document.querySelectorAll('[data-annotate-root]')
      const host = hosts[0] as (HTMLElement & { shadowRoot: ShadowRoot | null }) | undefined
      return { count: hosts.length, shadowReachable: !!host?.shadowRoot }
    })
    expect(overlay.count).toBe(1)
    expect(overlay.shadowReachable).toBe(false)

    // ---- §13/§21 empty publish refuses -------------------------------------
    const emptyPublish = await sw.evaluate(() =>
      (globalThis as unknown as { publishDryRun: () => Promise<string> })
        .publishDryRun()
        .then(() => 'built', (e: Error) => e.message),
    )
    expect(emptyPublish).toMatch(/Nothing to publish/)

    await page.screenshot({ path: `${SHOTS}/01-toolbar-default.png` })

    // ---- §6 pin, §7 P1 note, §5 default-red rect ---------------------------
    expect(await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.pinBySelector('.cta'))).toBe(true)
    expect(await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.pinBadgeCount())).toBe(1)
    expect(await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.addFloatingNote(60, 320, 'checkout button does nothing', 1))).toBe(true)
    expect(await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.drawRect(120, 380, 300, 460))).toBe(true)
    await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.flush())
    await page.screenshot({ path: `${SHOTS}/02-pin-note-draw.png` })

    // ---- §6.3 element metadata + §5 color + §7 priority --------------------
    const stored = await sw.evaluate(async () => {
      const { session } = await chrome.storage.local.get('session')
      const s = session as {
        environment: Record<string, unknown> | null
        pages: {
          elements: Record<string, unknown>[]
          notes: Record<string, unknown>[]
          drawings: Record<string, unknown>[]
        }[]
      }
      const p = s.pages[0]!
      return { env: s.environment, el: p.elements[0], note: p.notes[0], drawing: p.drawings[0] }
    })
    expect(stored.env).toBeTruthy()
    expect(stored.env!.extension_version).toBe('0.2.0')
    for (const k of [
      'selector',
      'tag',
      'classes',
      'bbox_viewport',
      'bbox_document',
      'text_excerpt',
      'computed_css',
      'parent_layout',
    ]) {
      expect(stored.el, `element missing ${k}`).toHaveProperty(k)
    }
    expect(String(stored.el!.tag)).toBe(String(stored.el!.tag).toLowerCase())
    expect(stored.note!.text).toBe('checkout button does nothing')
    expect(stored.note!.priority).toBe(1)
    expect(stored.drawing!.type).toBe('rect')
    // Default ink is now the token red #ef4444 (was #ff3333) — see theme.ts.
    expect(String(stored.drawing!.color).toLowerCase()).toBe('#ef4444')

    // ---- §8 undo removes the most recent creation (the drawing) ------------
    expect(await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.undo())).toBe(true)
    await page.evaluate(() => (window as unknown as { __annotateTestApi: Api }).__annotateTestApi.flush())
    const drawingsAfterUndo = await sw.evaluate(async () => {
      const { session } = await chrome.storage.local.get('session')
      return (session as { pages: { drawings: unknown[] }[] }).pages[0]!.drawings.length
    })
    expect(drawingsAfterUndo).toBe(0)

    // ---- §10 capture records viewport/scroll/document_size + PNG ----------
    await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'http://localhost:8788/*' })
      await (globalThis as unknown as { captureForTab: (i: number) => Promise<void> }).captureForTab(tabs[0]!.id!)
    })
    const captured = await sw.evaluate(async () => {
      const { session } = await chrome.storage.local.get('session')
      const p = (session as {
        pages: { screenshot: string | null; scroll: unknown; document_size: unknown; viewport: unknown }[]
      }).pages[0]!
      return { hasShot: !!p.screenshot, scroll: p.scroll, docSize: p.document_size, viewport: p.viewport }
    })
    expect(captured.hasShot).toBe(true)
    expect(captured.scroll).not.toBeNull()
    expect(captured.docSize).not.toBeNull()
    expect(captured.viewport).not.toBeNull()

    // ---- §13 real publish bundle: decode & inspect out-of-band ------------
    const b64 = await sw.evaluate(() =>
      (globalThis as unknown as { publishDryRun: () => Promise<string> }).publishDryRun(),
    )
    writeFileSync(`${SHOTS}/bundle.b64`, b64)
    expect(b64.startsWith('UEsD')).toBe(true) // PK zip magic
  } finally {
    await ctx.close()
  }
})

test('QA sweep: popup no-session state (unconfigured)', async () => {
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await launch()
  try {
    const sw = await swOf(ctx)
    const extensionId = new URL(sw.url()).host
    const tab = await ctx.newPage()
    await tab.goto(FIXTURE)
    await tab.bringToFront()

    const popup = await ctx.newPage()
    await popup.goto(`chrome-extension://${extensionId}/src/popup/index.html`)
    await popup.waitForLoadState('domcontentloaded')
    await popup.waitForTimeout(500)
    await popup.screenshot({ path: `${SHOTS}/03-popup-no-session.png` })
    const text = (await popup.locator('body').innerText()).replace(/\s+/g, ' ')
    expect(text).toMatch(/Start annotating this page/i)
    expect(text).toMatch(/Connect to Orbiter/i)
  } finally {
    await ctx.close()
  }
})

test('QA sweep: options page client-side validation', async () => {
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await launch()
  try {
    const sw = await swOf(ctx)
    const extensionId = new URL(sw.url()).host
    const opts = await ctx.newPage()
    await opts.goto(`chrome-extension://${extensionId}/src/options/index.html`)
    await opts.waitForLoadState('domcontentloaded')
    await opts.waitForTimeout(400)
    await opts.screenshot({ path: `${SHOTS}/04-options-default.png` })

    const testBtn = opts.getByRole('button', { name: /Test connection/i })
    await expect(testBtn).toBeVisible()

    const urlField = opts.getByLabel(/Orbiter URL/i)
    const keyField = opts.getByLabel(/API key/i)

    await testBtn.click()
    await opts.waitForTimeout(200)
    expect((await opts.locator('body').innerText()).replace(/\s+/g, ' ')).toMatch(/Enter the Orbiter URL/i)

    await urlField.fill('ftp://x')
    await testBtn.click()
    await opts.waitForTimeout(200)
    expect((await opts.locator('body').innerText()).replace(/\s+/g, ' ')).toMatch(/must start with http/i)

    await urlField.fill('http://localhost:3100')
    await keyField.fill('')
    await testBtn.click()
    await opts.waitForTimeout(200)
    expect((await opts.locator('body').innerText()).replace(/\s+/g, ' ')).toMatch(/Enter your API key/i)

    await keyField.fill('nope_123')
    await testBtn.click()
    await opts.waitForTimeout(200)
    expect((await opts.locator('body').innerText()).replace(/\s+/g, ' ')).toMatch(/start with "orbiter_"/i)
    await opts.screenshot({ path: `${SHOTS}/05-options-validation.png` })
  } finally {
    await ctx.close()
  }
})
