// src/background/outbox.ts
// Durable retry queue for a failed Orbiter submission. One job at a time —
// the extension only ever has one live session, and the job takes ownership
// of the session snapshot the moment it is queued (the live session is
// discarded). unlimitedStorage makes storing data-URL screenshots fine.
import type { Session } from '../shared/types'
import type { ScreenshotUpload } from '../shared/export'

export interface OutboxJob {
  sessionSnapshot: Session
  projectId: string
  /** Screenshots already uploaded (keyed by INTERNAL page_id) — retries skip these. */
  uploaded: Record<string, ScreenshotUpload>
  attempts: number
  /** Epoch ms of the next retry; null once dead. */
  nextAt: number | null
  state: 'queued' | 'dead'
  lastError: string
}

const KEY = 'outbox'
export const OUTBOX_ALARM = 'annotate-outbox-retry'
export const BACKOFF_MINUTES = [1, 5, 15, 60, 360, 1440] as const
export const MAX_ATTEMPTS = BACKOFF_MINUTES.length

export async function loadOutbox(): Promise<OutboxJob | null> {
  const { [KEY]: job } = await chrome.storage.local.get(KEY)
  return (job as OutboxJob | undefined) ?? null
}

export async function saveOutbox(job: OutboxJob): Promise<void> {
  await chrome.storage.local.set({ [KEY]: job })
}

export async function clearOutbox(): Promise<void> {
  await chrome.storage.local.remove(KEY)
}

/** Delay before the next attempt after `attempts` failures; null → give up. */
export function nextDelayMs(attempts: number): number | null {
  const minutes = BACKOFF_MINUTES[attempts - 1]
  return minutes === undefined ? null : minutes * 60_000
}

/**
 * Fold a submit failure into the job: bump attempts, then either schedule the
 * next retry (retryable error, budget left) or dead-letter (non-retryable
 * error — e.g. the key was revoked while queued — or backoff exhausted).
 */
export function markFailure(
  job: OutboxJob,
  error: { message: string; retryable: boolean },
  now: number,
): OutboxJob {
  const attempts = job.attempts + 1
  const delay = error.retryable ? nextDelayMs(attempts) : null
  if (delay === null) {
    return { ...job, attempts, state: 'dead', nextAt: null, lastError: error.message }
  }
  return { ...job, attempts, state: 'queued', nextAt: now + delay, lastError: error.message }
}
