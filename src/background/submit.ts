// src/background/submit.ts
// Pure-ish submit orchestration: upload screenshots (R2 presign → PUT, with
// the inline-base64 fallback when the server has no R2), build the v1.3
// submission payload, POST it. API calls are injected so this unit-tests
// without fetch (same pattern as capture.ts's CaptureDeps).
import {
  ApiError,
  requestUpload,
  putScreenshot,
  submitIntake,
  type ApiCredentials,
  type IntakeSubmitResult,
  type UploadTicket,
} from '../shared/api'
import { buildSubmissionPayload, type ScreenshotUpload } from '../shared/export'
import { bytesToBase64, dataUrlToBytes } from './util'
import type { Session } from '../shared/types'

export const MAX_PAGES = 30
// The intake POST rides through Vercel's ~4.5MB body limit. The real wire
// boundary is UTF-8 BYTES of the whole `{ projectId, bundle }` envelope, not
// UTF-16 chars of the bundle — a multibyte payload can be well under the char
// budget yet over the byte limit and draw an opaque Vercel 413. MAX_BUNDLE_BYTES
// guards the actual wire size with headroom under 4.5MB. MAX_BUNDLE_JSON_CHARS
// is retained as the char-budget reference for the inline-fallback caps below.
export const MAX_BUNDLE_BYTES = 4_000_000
export const MAX_BUNDLE_JSON_CHARS = 4_000_000
export const MAX_INLINE_CHARS_PER_SHOT = 2_000_000
export const MAX_INLINE_CHARS_TOTAL = 3_000_000
const MAX_EDGE_PX = 2560

/** MongoDB ObjectId shape — the destination projectId the popup picker supplies. */
const PROJECT_ID_RE = /^[a-f0-9]{24}$/i

/** Local pre-flight problem (size caps, empty session) — never retried. */
export class SubmitGuardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SubmitGuardError'
  }
}

/**
 * Guard the destination projectId at the message boundary: a missing/malformed
 * id (no explicit pick, or a corrupted value) is a local, non-retryable problem
 * — throw so the caller keeps the session 'active' and the user re-picks,
 * rather than POSTing garbage that would 400/404.
 */
export function assertValidProjectId(projectId: string): void {
  if (!PROJECT_ID_RE.test(projectId)) {
    throw new SubmitGuardError('Pick a destination project before sending')
  }
}

export interface SubmitApi {
  requestUpload: typeof requestUpload
  putScreenshot: typeof putScreenshot
  submitIntake: typeof submitIntake
  prepareScreenshot: (dataUrl: string) => Promise<Uint8Array>
}

/**
 * Decode a stored screenshot data-URL and downscale it when its longest edge
 * exceeds MAX_EDGE_PX (retina captures of large windows). Falls through to
 * the original bytes wherever OffscreenCanvas is unavailable or decode fails.
 */
export async function prepareScreenshot(dataUrl: string): Promise<Uint8Array> {
  const bytes = dataUrlToBytes(dataUrl)
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    return bytes
  }
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }))
    const scale = MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height)
    if (scale >= 1) return bytes
    const canvas = new OffscreenCanvas(
      Math.round(bitmap.width * scale),
      Math.round(bitmap.height * scale),
    )
    const ctx = canvas.getContext('2d')
    if (!ctx) return bytes
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return new Uint8Array(await blob.arrayBuffer())
  } catch {
    return bytes
  } finally {
    bitmap?.close()
  }
}

export const realSubmitApi: SubmitApi = {
  requestUpload,
  putScreenshot,
  submitIntake,
  prepareScreenshot,
}

export function guardSession(session: Session): void {
  if (session.pages.length === 0) throw new SubmitGuardError('Nothing to submit')
  if (session.pages.length > MAX_PAGES) {
    throw new SubmitGuardError(`Too many pages (max ${MAX_PAGES}) — export as zip instead`)
  }
}

/**
 * Upload every captured page's screenshot, skipping pages already present in
 * `uploaded`. MUTATES `uploaded` as it goes so a mid-way failure keeps the
 * finished uploads — the outbox resumes from exactly there with fresh
 * presigns. Over-budget inline-fallback pages ship with `screenshot: null`
 * rather than failing the whole submission.
 */
export async function uploadScreenshots(
  session: Session,
  creds: ApiCredentials,
  uploaded: Record<string, ScreenshotUpload>,
  api: SubmitApi,
): Promise<void> {
  let inlineTotal = 0
  for (const page of session.pages) {
    if (!page.screenshot || uploaded[page.page_id]) continue
    const bytes = await api.prepareScreenshot(page.screenshot)

    let ticket: UploadTicket
    try {
      ticket = await api.requestUpload(creds, {
        filename: `${page.page_id}.png`,
        contentType: 'image/png',
      })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'R2_NOT_CONFIGURED') {
        const b64 = bytesToBase64(bytes)
        if (
          b64.length > MAX_INLINE_CHARS_PER_SHOT ||
          inlineTotal + b64.length > MAX_INLINE_CHARS_TOTAL
        ) {
          continue
        }
        inlineTotal += b64.length
        ticket = await api.requestUpload(creds, {
          filename: `${page.page_id}.png`,
          contentType: 'image/png',
          base64Data: b64,
        })
      } else {
        throw err
      }
    }

    if (ticket.uploadUrl) await api.putScreenshot(ticket.uploadUrl, bytes)
    uploaded[page.page_id] = { file_key: ticket.fileKey, url: ticket.publicUrl }
  }
}

/**
 * Full submit of a pruned session snapshot. Throws ApiError (retryable flag
 * decides queueing) or SubmitGuardError (never retried). `uploaded` carries
 * resume state across outbox attempts.
 */
export async function performSubmit(
  session: Session,
  projectId: string,
  creds: ApiCredentials,
  uploaded: Record<string, ScreenshotUpload>,
  api: SubmitApi = realSubmitApi,
): Promise<IntakeSubmitResult> {
  guardSession(session)
  // Pre-flight size tripwire BEFORE spending any uploads: the final bundle's
  // size is dominated by annotation data (screenshots become short refs), so an
  // over-cap bundle is over-cap regardless of upload outcome. Estimate with a
  // placeholder ref per captured page so we bail early instead of orphaning R2
  // objects. Measured in BYTES of the actual `{ projectId, bundle }` wire
  // envelope so this fires exactly where Vercel would otherwise 413. The
  // post-upload check below still catches the inline-fallback case.
  if (wireBytes(projectId, buildSubmissionPayload(session, estimateUploads(session))) > MAX_BUNDLE_BYTES) {
    throw new SubmitGuardError('Annotation bundle too large — export as zip instead')
  }
  await uploadScreenshots(session, creds, uploaded, api)
  const bundle = buildSubmissionPayload(session, uploaded)
  if (wireBytes(projectId, bundle) > MAX_BUNDLE_BYTES) {
    throw new SubmitGuardError('Annotation bundle too large — export as zip instead')
  }
  return api.submitIntake(creds, { projectId, bundle })
}

/** UTF-8 byte length of the exact POST body Orbiter receives (`{ projectId, bundle }`). */
function wireBytes(projectId: string, bundle: unknown): number {
  return new TextEncoder().encode(JSON.stringify({ projectId, bundle })).length
}

// Upper-bound-ish screenshot refs for the pre-flight estimate: a stand-in URL
// roughly the length of a real R2 public URL for every page that has a capture.
const PLACEHOLDER_REF: ScreenshotUpload = { file_key: 'x'.repeat(80), url: 'x'.repeat(120) }
function estimateUploads(session: Session): Record<string, ScreenshotUpload> {
  const refs: Record<string, ScreenshotUpload> = {}
  for (const page of session.pages) {
    if (page.screenshot) refs[page.page_id] = PLACEHOLDER_REF
  }
  return refs
}
