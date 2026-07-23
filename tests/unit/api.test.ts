// tests/unit/api.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  ApiError,
  fetchProjects,
  kindForStatus,
  requestUpload,
  putScreenshot,
  submitIntake,
} from '../../src/shared/api'

const CREDS = { apiBaseUrl: 'https://orbiter.example.com', apiKey: 'orbiter_key' }

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

describe('request plumbing (via submitIntake)', () => {
  it('sends the Bearer key and JSON content type to the joined URL', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { success: true, data: { submissionId: 's1', duplicate: false, enrichmentStatus: 'pending', bugs: [] } }))

    await submitIntake(CREDS, { projectId: 'p1', bundle: {} })

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://orbiter.example.com/api/v1/intake/submissions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer orbiter_key')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(init.method).toBe('POST')
  })

  it('returns the envelope data on success', async () => {
    const data = { submissionId: 's1', duplicate: true, enrichmentStatus: 'enriched', bugs: [{ id: 'b1', title: 'T' }] }
    fetchMock.mockResolvedValue(jsonResponse(200, { success: true, data }))
    expect(await submitIntake(CREDS, { projectId: 'p1', bundle: {} })).toEqual(data)
  })

  it.each([
    [401, 'auth', false],
    [403, 'forbidden', false],
    [400, 'validation', false],
    [413, 'too-large', false],
    [409, 'conflict', false],
    [429, 'rate-limited', true],
    [500, 'server', true],
  ] as const)('maps HTTP %i to kind %s (retryable=%s)', async (status, kind, retryable) => {
    fetchMock.mockResolvedValue(jsonResponse(status, { success: false, error: { code: 'X', message: 'nope' } }))
    const err = await submitIntake(CREDS, { projectId: 'p1', bundle: {} }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).kind).toBe(kind)
    expect((err as ApiError).retryable).toBe(retryable)
    expect((err as ApiError).message).toBe('nope')
  })

  it('folds error.details into the surfaced message (real reason survives)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Validation failed', details: 'points exceeds 10000' },
      }),
    )
    const err = await submitIntake(CREDS, { projectId: 'p1', bundle: {} }).catch((e: unknown) => e)
    expect((err as ApiError).kind).toBe('validation')
    expect((err as ApiError).message).toContain('Validation failed')
    expect((err as ApiError).message).toContain('points exceeds 10000')
  })

  it('maps a platform 413 with no JSON envelope to too-large (Vercel body limit)', async () => {
    fetchMock.mockResolvedValue(new Response('<html>Request Entity Too Large</html>', { status: 413 }))
    const err = await submitIntake(CREDS, { projectId: 'p1', bundle: {} }).catch((e: unknown) => e)
    expect((err as ApiError).kind).toBe('too-large')
    expect((err as ApiError).retryable).toBe(false)
    expect((err as ApiError).message).toContain('413')
  })
})

describe('kindForStatus', () => {
  it('maps 413 to too-large, which is non-retryable', () => {
    expect(kindForStatus(413)).toBe('too-large')
    expect(new ApiError('too-large', 'x', 413).retryable).toBe(false)
  })

  it('keeps the existing status → kind mapping', () => {
    expect(kindForStatus(401)).toBe('auth')
    expect(kindForStatus(403)).toBe('forbidden')
    expect(kindForStatus(409)).toBe('conflict')
    expect(kindForStatus(429)).toBe('rate-limited')
    expect(kindForStatus(500)).toBe('server')
    expect(kindForStatus(400)).toBe('validation')
  })

  it('maps a rejected fetch to a retryable network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const err = await submitIntake(CREDS, { projectId: 'p1', bundle: {} }).catch((e: unknown) => e)
    expect((err as ApiError).kind).toBe('network')
    expect((err as ApiError).retryable).toBe(true)
  })

  it('survives a non-JSON error body', async () => {
    fetchMock.mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502 }))
    const err = await submitIntake(CREDS, { projectId: 'p1', bundle: {} }).catch((e: unknown) => e)
    expect((err as ApiError).kind).toBe('server')
    expect((err as ApiError).message).toContain('502')
  })

  it('exposes the server error code (R2_NOT_CONFIGURED fallback signal)', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { success: false, error: { code: 'R2_NOT_CONFIGURED', message: 'no storage' } }))
    const err = await requestUpload(CREDS, { filename: 'x.png', contentType: 'image/png' }).catch((e: unknown) => e)
    expect((err as ApiError).code).toBe('R2_NOT_CONFIGURED')
  })
})

describe('fetchProjects', () => {
  it('unwraps and maps the projects list', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      success: true,
      data: { projects: [{ id: 'p1', name: 'Portal', extra: 'ignored' }], page: 1, limit: 100, total: 1 },
    }))
    expect(await fetchProjects(CREDS)).toEqual([{ id: 'p1', name: 'Portal' }])
    const [url] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://orbiter.example.com/api/v1/projects?limit=100')
  })

  it('returns an empty list on a malformed envelope (missing projects), no TypeError', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { success: true, data: {} }))
    expect(await fetchProjects(CREDS)).toEqual([])
  })
})

describe('putScreenshot', () => {
  it('PUTs bytes with the png content type and no auth header', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    await putScreenshot('https://r2.example.com/presigned', new Uint8Array([1, 2]))
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://r2.example.com/presigned')
    expect(init.method).toBe('PUT')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('image/png')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
  })

  it('throws a retryable error on any non-2xx (fresh presign cures expiry)', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }))
    const err = await putScreenshot('https://r2.example.com/presigned', new Uint8Array()).catch((e: unknown) => e)
    expect((err as ApiError).retryable).toBe(true)
  })
})
