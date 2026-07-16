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

// Small grace before firing a reconciled retry, so a just-woken service worker
// finishes bootstrapping before it starts uploading.
const RECONCILE_GRACE_MS = 5_000

/**
 * When (epoch ms) an alarm should be (re-)armed for `job`, or null if none is
 * needed. Used on service-worker startup to recover a queued job whose one-shot
 * alarm was consumed by a retry that then died mid-flight (SW eviction, crash):
 * the job is left `queued` with a past `nextAt` and no pending alarm, so nothing
 * would ever retry it. A future `nextAt` is honored as-is; a past/absent one
 * fires after a short grace. `dead` and cleared jobs never re-arm.
 */
export function reconcileAlarmWhen(job: OutboxJob | null, now: number): number | null {
  if (!job || job.state !== 'queued') return null
  if (job.nextAt !== null && job.nextAt > now) return job.nextAt
  return now + RECONCILE_GRACE_MS
}

/** True when this job is the same report as `other` (session id is the identity). */
export function isSameJob(job: OutboxJob, other: OutboxJob | null): boolean {
  return other !== null && other.sessionSnapshot.id === job.sessionSnapshot.id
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
