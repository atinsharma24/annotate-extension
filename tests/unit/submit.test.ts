// tests/unit/submit.test.ts
import { describe, it, expect, vi } from 'vitest'
import {
  uploadScreenshots,
  performSubmit,
  guardSession,
  assertValidProjectId,
  prepareScreenshot,
  SubmitGuardError,
  MAX_PAGES,
  MAX_BUNDLE_BYTES,
  MAX_BUNDLE_JSON_CHARS,
  type SubmitApi,
} from '../../src/background/submit'
import { prunEmptyPages, backfillEnvironments } from '../../src/background/util'
import { ApiError } from '../../src/shared/api'
import type { ScreenshotUpload } from '../../src/shared/export'
import type { EnvConfig, Session, PageEntry } from '../../src/shared/types'

const PNG = 'data:image/png;base64,aGVsbG8=' // "hello"

function makePage(id: string, over: Partial<PageEntry> = {}): PageEntry {
  return {
    page_id: id,
    url: `https://a.com/${id}`,
    title: id,
    captured_at: '2026-07-16T00:00:00.000Z',
    viewport: { width: 100, height: 100, dpr: 1 },
    scroll: { x: 0, y: 0 },
    document_size: { width: 100, height: 100 },
    screenshot: PNG,
    elements: [],
    drawings: [],
    notes: [{ id: 'N1', attached_to: null, text: 'note' }],
    ...over,
  }
}

function makeSession(pages: PageEntry[]): Session {
  return {
    id: 'sess-1',
    created_at: '2026-07-16T00:00:00.000Z',
    status: 'publishing',
    environment: null,
    pages,
  }
}

const CREDS = { apiBaseUrl: 'https://orbiter.dev', apiKey: 'orbiter_k' }

function fakeApi(over: Partial<SubmitApi> = {}): SubmitApi {
  let n = 0
  return {
    requestUpload: vi.fn(async (_c, body) => ({
      uploadUrl: `https://r2.dev/put/${body.filename}`,
      fileKey: `uploads/u/${body.filename}`,
      publicUrl: `https://r2.dev/${body.filename}?v=${++n}`,
    })),
    putScreenshot: vi.fn(async () => {}),
    submitIntake: vi.fn(async () => ({
      submissionId: 's1',
      duplicate: false,
      enrichmentStatus: 'pending',
      bugs: [{ id: 'b1', title: 'T' }],
    })),
    prepareScreenshot: vi.fn(async (dataUrl: string) =>
      Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0)),
    ),
    ...over,
  }
}

describe('guardSession', () => {
  it('rejects an empty session', () => {
    expect(() => guardSession(makeSession([]))).toThrow(SubmitGuardError)
  })

  it('rejects more than MAX_PAGES pages', () => {
    const pages = Array.from({ length: MAX_PAGES + 1 }, (_, i) => makePage(`p${i}`))
    expect(() => guardSession(makeSession(pages))).toThrow(/Too many pages/)
  })
})

describe('uploadScreenshots', () => {
  it('presigns, PUTs, and records refs for every captured page', async () => {
    const api = fakeApi()
    const uploaded: Record<string, ScreenshotUpload> = {}
    await uploadScreenshots(makeSession([makePage('p1'), makePage('p2', { screenshot: null })]), CREDS, uploaded, api)

    expect(api.requestUpload).toHaveBeenCalledTimes(1)
    expect(api.putScreenshot).toHaveBeenCalledWith('https://r2.dev/put/p1.png', expect.any(Uint8Array))
    expect(uploaded.p1).toEqual({
      file_key: 'uploads/u/p1.png',
      url: expect.stringContaining('p1.png'),
    })
    expect(uploaded.p2).toBeUndefined()
  })

  it('skips pages already uploaded (outbox resume)', async () => {
    const api = fakeApi()
    const uploaded: Record<string, ScreenshotUpload> = {
      p1: { file_key: 'k1', url: 'https://r2.dev/old' },
    }
    await uploadScreenshots(makeSession([makePage('p1'), makePage('p2')]), CREDS, uploaded, api)
    expect(api.requestUpload).toHaveBeenCalledTimes(1)
    expect(uploaded.p1!.url).toBe('https://r2.dev/old')
    expect(uploaded.p2).toBeDefined()
  })

  it('keeps finished uploads when a later PUT fails (mutating map survives the throw)', async () => {
    const api = fakeApi()
    ;(api.putScreenshot as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ApiError('server', 'HTTP 500', 500))
    const uploaded: Record<string, ScreenshotUpload> = {}

    await expect(
      uploadScreenshots(makeSession([makePage('p1'), makePage('p2')]), CREDS, uploaded, api),
    ).rejects.toThrow('HTTP 500')
    expect(uploaded.p1).toBeDefined()
    expect(uploaded.p2).toBeUndefined()
  })

  it('falls back to inline base64 when R2 is unconfigured', async () => {
    const api = fakeApi()
    ;(api.requestUpload as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new ApiError('server', 'no storage', 503, 'R2_NOT_CONFIGURED'))
      .mockResolvedValueOnce({
        uploadUrl: null,
        fileKey: 'inline/p1.png',
        publicUrl: PNG,
        fallback: true,
      })
    const uploaded: Record<string, ScreenshotUpload> = {}
    await uploadScreenshots(makeSession([makePage('p1')]), CREDS, uploaded, api)

    expect(api.requestUpload).toHaveBeenCalledTimes(2)
    const secondCall = (api.requestUpload as ReturnType<typeof vi.fn>).mock.calls[1]![1] as {
      base64Data?: string
    }
    expect(secondCall.base64Data).toBe('aGVsbG8=')
    expect(api.putScreenshot).not.toHaveBeenCalled()
    expect(uploaded.p1).toEqual({ file_key: 'inline/p1.png', url: PNG })
  })

  it('ships an over-budget inline page without pixels instead of failing', async () => {
    const bigBytes = new Uint8Array(2_000_000) // → >2.6M base64 chars, over per-shot budget
    const api = fakeApi({
      prepareScreenshot: vi.fn(async () => bigBytes),
    })
    ;(api.requestUpload as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ApiError('server', 'no storage', 503, 'R2_NOT_CONFIGURED'),
    )
    const uploaded: Record<string, ScreenshotUpload> = {}
    await uploadScreenshots(makeSession([makePage('p1')]), CREDS, uploaded, api)
    expect(uploaded.p1).toBeUndefined() // page ships with screenshot: null
  })

  it('propagates non-R2 upload errors', async () => {
    const api = fakeApi()
    ;(api.requestUpload as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ApiError('auth', 'bad key', 401),
    )
    await expect(
      uploadScreenshots(makeSession([makePage('p1')]), CREDS, {}, api),
    ).rejects.toThrow('bad key')
  })
})

describe('performSubmit', () => {
  it('submits a v1.3 bundle with renumbered pages, upload refs, and v1.6 context', async () => {
    const api = fakeApi()
    const result = await performSubmit(
      makeSession([
        makePage('pxyz-1', {
          build: { sha: 'a3f9c21deadbeef', source: 'meta' },
          environment: 'local',
          console_log: [{ ts: 't', kind: 'console.error', message: 'boom' }],
          notes: [{ id: 'N1', attached_to: null, text: 'note', errors_in_last_10s: 2 }],
        }),
      ]),
      'proj1',
      CREDS,
      {},
      api,
    )

    expect(result.bugs![0]!.id).toBe('b1')
    const payload = (api.submitIntake as ReturnType<typeof vi.fn>).mock.calls[0]![1] as {
      projectId: string
      bundle: {
        schema_version: string
        pages: {
          page_id: string
          screenshot: unknown
          build?: { sha: string | null; source: string | null }
          environment?: string
          console_log?: { kind: string; message: string }[]
          notes: { id: string; errors_in_last_10s?: number }[]
        }[]
      }
    }
    expect(payload.projectId).toBe('proj1')
    expect(payload.bundle.schema_version).toBe('1.3')
    expect(payload.bundle.pages[0]!.page_id).toBe('page-01')
    expect(payload.bundle.pages[0]!.screenshot).toEqual({
      file_key: 'uploads/u/pxyz-1.png',
      url: expect.stringContaining('pxyz-1.png'),
    })
    // v1.6 per-page context rides along on the submit path (SubmissionPage
    // spreads ...p, so PageEntry's context fields flow through unchanged).
    expect(payload.bundle.pages[0]!.build).toEqual({ sha: 'a3f9c21deadbeef', source: 'meta' })
    expect(payload.bundle.pages[0]!.environment).toBe('local') // page-tier, distinct from session env
    expect(payload.bundle.pages[0]!.console_log).toEqual([{ ts: 't', kind: 'console.error', message: 'boom' }])
    expect(payload.bundle.pages[0]!.notes[0]!.errors_in_last_10s).toBe(2)
    expect(JSON.stringify(payload.bundle)).not.toContain('base64,aGVsbG8') // no inline pixels in the R2 path
  })

  it('submits a legacy page (no context keys) cleanly — emits absent keys, not nulls', async () => {
    const api = fakeApi()
    // A pre-v1.6 page: build/environment/console_log omitted entirely. The submit
    // path spreads ...p and does NOT null-default (unlike buildAnnotationsJson),
    // so these keys are ABSENT on the wire — the Orbiter validator accepts absent.
    await performSubmit(makeSession([makePage('pxyz-1')]), 'proj1', CREDS, {}, api)
    const payload = (api.submitIntake as ReturnType<typeof vi.fn>).mock.calls[0]![1] as {
      bundle: { pages: Record<string, unknown>[] }
    }
    const page = payload.bundle.pages[0]!
    expect(page.screenshot).toEqual({
      file_key: 'uploads/u/pxyz-1.png',
      url: expect.stringContaining('pxyz-1.png'),
    })
    expect('build' in page).toBe(false)
    expect('environment' in page).toBe(false)
    expect('console_log' in page).toBe(false)
  })

  it('rejects an oversized bundle before uploading OR POSTing (no orphaned R2 objects)', async () => {
    const api = fakeApi()
    const hugeNote = 'x'.repeat(5_000_000)
    await expect(
      performSubmit(
        makeSession([makePage('p1', { notes: [{ id: 'N1', attached_to: null, text: hugeNote }] })]),
        'proj1',
        CREDS,
        {},
        api,
      ),
    ).rejects.toThrow(/too large/)
    // Pre-flight guard bails before spending any uploads.
    expect(api.requestUpload).not.toHaveBeenCalled()
    expect(api.putScreenshot).not.toHaveBeenCalled()
    expect(api.submitIntake).not.toHaveBeenCalled()
  })

  it('rejects a multibyte bundle under the char cap but over the BYTE cap (real Vercel boundary)', async () => {
    const api = fakeApi()
    // ~1.4M '€' chars ≈ 4.2M UTF-8 bytes: comfortably under MAX_BUNDLE_JSON_CHARS
    // (a UTF-16 char count) yet over MAX_BUNDLE_BYTES (the actual wire boundary),
    // so the old char guard would have shipped it into a silent 413.
    const multibyteNote = '€'.repeat(1_400_000)
    const session = makeSession([
      makePage('p1', { notes: [{ id: 'N1', attached_to: null, text: multibyteNote }] }),
    ])
    expect(JSON.stringify(session).length).toBeLessThan(MAX_BUNDLE_JSON_CHARS)
    expect(new TextEncoder().encode(JSON.stringify(session)).length).toBeGreaterThan(MAX_BUNDLE_BYTES)
    await expect(performSubmit(session, 'proj1', CREDS, {}, api)).rejects.toThrow(SubmitGuardError)
    expect(api.requestUpload).not.toHaveBeenCalled()
    expect(api.submitIntake).not.toHaveBeenCalled()
  })
})

// Guards the background submit/outbox path (handleSubmit): a notes-only page is
// never captured, so the capture path never classifies its environment. The
// handler backfills it before performSubmit AND before queueing to the outbox —
// mirror that exact preparation (prunEmptyPages → backfillEnvironments) here and
// assert the URL-derived environment reaches the submit bundle. Without the
// backfill the key is absent, which is the regression this locks down.
describe('submit path backfills environment for never-captured pages', () => {
  const cfg: EnvConfig = { staging: [], production: [] }

  function notesOnlySession(): Session {
    // screenshot:null (never captured) + no `environment` key (capture never ran).
    return makeSession([
      makePage('p1', {
        url: 'http://localhost:3000/checkout',
        screenshot: null,
        notes: [{ id: 'N1', attached_to: null, text: 'checkout button does nothing' }],
      }),
    ])
  }

  function bundlePages(api: SubmitApi): { environment?: string }[] {
    const payload = (api.submitIntake as ReturnType<typeof vi.fn>).mock.calls[0]![1] as {
      bundle: { pages: { environment?: string }[] }
    }
    return payload.bundle.pages
  }

  it('classifies a notes-only page from its URL before submitting', async () => {
    const api = fakeApi()
    const ready = backfillEnvironments(prunEmptyPages(notesOnlySession()), cfg)
    await performSubmit(ready, 'proj1', CREDS, {}, api)
    expect(bundlePages(api)[0]!.environment).toBe('local')
  })

  it('without the backfill the environment key would be absent (the fixed bug)', async () => {
    const api = fakeApi()
    // The un-backfilled snapshot — what the pre-fix handler shipped.
    await performSubmit(prunEmptyPages(notesOnlySession()), 'proj1', CREDS, {}, api)
    expect('environment' in bundlePages(api)[0]!).toBe(false)
  })
})

describe('assertValidProjectId', () => {
  it('accepts a 24-hex ObjectId (the popup picker supplies these)', () => {
    expect(() => assertValidProjectId('a1b2c3d4e5f6a1b2c3d4e5f6')).not.toThrow()
    expect(() => assertValidProjectId('A1B2C3D4E5F6A1B2C3D4E5F6')).not.toThrow()
  })

  it('rejects a missing/malformed id with a non-retryable guard error', () => {
    for (const bad of [
      '', // no explicit pick
      'proj1', // too short
      'a1b2c3d4e5f6a1b2c3d4e5f', // 23 chars
      'a1b2c3d4e5f6a1b2c3d4e5f6a', // 25 chars
      'g1b2c3d4e5f6a1b2c3d4e5f6', // non-hex
    ]) {
      expect(() => assertValidProjectId(bad)).toThrow(SubmitGuardError)
    }
  })
})

describe('prepareScreenshot', () => {
  it('falls back to the original bytes when the image cannot be decoded', async () => {
    // PNG here is not a real image; decode fails (or the canvas APIs are
    // missing) and the original bytes must come back untouched.
    const bytes = await prepareScreenshot(PNG)
    expect(new TextDecoder().decode(bytes)).toBe('hello')
  })
})
