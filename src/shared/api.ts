// src/shared/api.ts
// Typed client for the Orbiter intake API. Every failure surfaces as an
// ApiError whose `retryable` flag drives the outbox decision: network / 5xx /
// 429 are worth retrying, auth / access / validation errors fail fast.

import { BACKEND_NAME } from './brand'

export type ApiErrorKind =
  | 'auth'          // 401 — bad or revoked key
  | 'forbidden'     // 403 — key valid, no access to the project
  | 'validation'    // 400/404 and other 4xx — payload problem
  | 'too-large'     // 413 — body over the platform/server byte limit (Vercel or the server backstop)
  | 'conflict'      // 409 — session already submitted by another user
  | 'rate-limited'  // 429
  | 'server'        // 5xx
  | 'network'       // fetch rejected (offline, DNS, CORS)

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status: number | undefined
  readonly code: string | undefined
  readonly retryable: boolean

  constructor(kind: ApiErrorKind, message: string, status?: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.code = code
    this.retryable = kind === 'network' || kind === 'server' || kind === 'rate-limited'
  }
}

export interface ApiCredentials {
  apiBaseUrl: string
  apiKey: string
}

interface Envelope<T> {
  success: boolean
  data: T
  error?: { code?: string; message?: string; details?: unknown }
}

export function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return 'auth'
  if (status === 403) return 'forbidden'
  if (status === 409) return 'conflict'
  if (status === 413) return 'too-large'
  if (status === 429) return 'rate-limited'
  if (status >= 500) return 'server'
  return 'validation'
}

/**
 * Server 400s hardcode `error.message` to a generic string and stash the real
 * field/size reason in `error.details` (which nothing used to read). Fold that
 * into the surfaced message so the popup can show WHY a report was rejected
 * instead of a bare "Validation failed".
 */
function foldDetails(message: string, details: unknown): string {
  if (details === undefined || details === null || details === '') return message
  let detail: string
  if (typeof details === 'string') detail = details
  else {
    try {
      detail = JSON.stringify(details)
    } catch {
      return message
    }
  }
  return detail && detail !== message ? `${message}: ${detail}` : message
}

async function request<T>(creds: ApiCredentials, path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${creds.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
  } catch (err) {
    throw new ApiError('network', `Cannot reach ${BACKEND_NAME}: ${String(err)}`)
  }

  let envelope: Envelope<T> | null = null
  try {
    envelope = (await res.json()) as Envelope<T>
  } catch {
    envelope = null
  }

  if (!res.ok || !envelope?.success) {
    // A platform 413 (Vercel body limit) arrives with no envelope; status alone
    // maps it to 'too-large' so the popup can still say "export as zip".
    const base = envelope?.error?.message ?? `${BACKEND_NAME} returned HTTP ${res.status}`
    throw new ApiError(
      kindForStatus(res.status),
      foldDetails(base, envelope?.error?.details),
      res.status,
      envelope?.error?.code,
    )
  }
  return envelope.data
}

export interface ProjectSummary {
  id: string
  name: string
}

/** List the projects the key's owner can file into (server-side scoped by role). */
export async function fetchProjects(creds: ApiCredentials): Promise<ProjectSummary[]> {
  const data = await request<{ projects?: { id: string; name: string }[] }>(
    creds,
    '/api/v1/projects?limit=100',
  )
  // Guard the shape: a malformed 200 envelope (missing `projects`) shouldn't
  // throw a bare TypeError — surface an empty list the caller renders cleanly.
  return (data?.projects ?? []).map((p) => ({ id: p.id, name: p.name }))
}

export interface UploadTicket {
  uploadUrl: string | null
  fileKey: string
  publicUrl: string
  fallback?: boolean
}

/**
 * Ask Orbiter where to put a screenshot. Without base64Data this returns a
 * presigned R2 PUT URL; when R2 is unconfigured the server answers 503
 * R2_NOT_CONFIGURED (surfaced as ApiError.code) and the caller re-requests
 * with base64Data to store the image inline.
 */
export function requestUpload(
  creds: ApiCredentials,
  body: { filename: string; contentType: string; base64Data?: string },
): Promise<UploadTicket> {
  return request<UploadTicket>(creds, '/api/v1/upload', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/**
 * PUT screenshot bytes to a presigned URL. Any failure is retryable: the
 * outbox re-presigns on the next attempt, which also cures expired URLs.
 */
export async function putScreenshot(uploadUrl: string, bytes: Uint8Array): Promise<void> {
  let res: Response
  try {
    res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: bytes as unknown as BodyInit,
    })
  } catch (err) {
    throw new ApiError('network', `Screenshot upload failed: ${String(err)}`)
  }
  if (!res.ok) {
    throw new ApiError('server', `Screenshot upload failed: HTTP ${res.status}`, res.status)
  }
}

export interface IntakeSubmitResult {
  submissionId: string
  duplicate: boolean
  // Review-inbox servers: the submission waits for human review; no tickets
  // exist yet. 'pending' | 'published' | 'dismissed'.
  status?: string
  // Enrichment-era servers only; review-inbox servers omit it.
  enrichmentStatus?: string
  // Empty (or absent) on review-inbox servers — tickets are created later,
  // when the report is published from the inbox.
  bugs?: { id: string; title: string }[]
  // Optional: older servers omit it entirely. Triage creates a task for feature
  // requests and for P0/P1 defects, so a submission can yield tasks as well as
  // bugs.
  tasks?: { id: string; title: string; taskNumber?: number }[]
}

export function submitIntake(
  creds: ApiCredentials,
  payload: { projectId: string; bundle: unknown },
): Promise<IntakeSubmitResult> {
  return request<IntakeSubmitResult>(creds, '/api/v1/intake/submissions', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}
