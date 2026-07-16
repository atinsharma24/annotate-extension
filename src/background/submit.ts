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
// The intake POST rides through Vercel's ~4.5MB body limit; with the R2 path
// the bundle is KBs, with the inline fallback it is bounded by the budgets
// below. 4M chars keeps comfortable headroom either way.
export const MAX_BUNDLE_JSON_CHARS = 4_000_000
export const MAX_INLINE_CHARS_PER_SHOT = 2_000_000
export const MAX_INLINE_CHARS_TOTAL = 3_000_000
const MAX_EDGE_PX = 2560

/** Local pre-flight problem (size caps, empty session) — never retried. */
export class SubmitGuardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SubmitGuardError'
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
  try {
    const bitmap = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }))
    const scale = MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height)
    if (scale >= 1) {
      bitmap.close()
      return bytes
    }
    const canvas = new OffscreenCanvas(
      Math.round(bitmap.width * scale),
      Math.round(bitmap.height * scale),
    )
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return bytes
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return new Uint8Array(await blob.arrayBuffer())
  } catch {
    return bytes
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
  await uploadScreenshots(session, creds, uploaded, api)
  const bundle = buildSubmissionPayload(session, uploaded)
  if (JSON.stringify(bundle).length > MAX_BUNDLE_JSON_CHARS) {
    throw new SubmitGuardError('Annotation bundle too large — export as zip instead')
  }
  return api.submitIntake(creds, { projectId, bundle })
}
