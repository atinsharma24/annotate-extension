// src/popup/render.ts
// Pure decision/formatting logic for the action popup. Kept framework-free and
// DOM-free so it can be unit-tested in isolation; main.ts owns the (thin) DOM
// wiring that calls into these.
import type { MsgResponse } from '../shared/types'

/** Mirror of the background's OutboxStatusData (queued/dead Orbiter report). */
export interface OutboxInfo {
  present: boolean
  state?: 'queued' | 'dead'
  attempts?: number
  nextAt?: number | null
  lastError?: string
}

/** Shape of the SESSION_STATUS response payload (see background handleSessionStatus). */
export interface StatusData {
  active: boolean
  pageCount?: number
  annotationCounts?: { elements: number; drawings: number; notes: number }
  configured?: boolean
  projectName?: string
  outbox?: OutboxInfo
}

/** Mirror of the background's SubmitOutcome. */
export interface SubmitOutcomeData {
  status: 'submitted' | 'queued'
  bugs?: { id: string; title: string }[]
  review?: boolean
  nextRetryAt?: number
}

/** Which screen the popup should show. */
export type PopupState = 'none' | 'active' | 'restricted'

/** Total annotations across all pages = elements + drawings + notes. */
export function countAnnotations(data: StatusData): number {
  const c = data.annotationCounts ?? { elements: 0, drawings: 0, notes: 0 }
  return c.elements + c.drawings + c.notes
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** One-line summary for the active-session header. */
export function describeStatus(data: StatusData): string {
  const pages = data.pageCount ?? 0
  const annotations = countAnnotations(data)
  return `Session active — ${plural(pages, 'page')} · ${plural(annotations, 'annotation')}`
}

/**
 * Decide the popup screen from a message response. Handles both SESSION_STATUS
 * (ok → active/none) and a START_SESSION failure (error 'restricted'). Any other
 * error resolves to 'none' so the user can still attempt to start.
 */
export function stateFromResponse(res: MsgResponse): PopupState {
  if (res.ok) {
    const data = res.data as StatusData | undefined
    return data?.active ? 'active' : 'none'
  }
  return res.error === 'restricted' ? 'restricted' : 'none'
}

/** Banner line for a queued/dead Orbiter report, or null when there is none. */
export function describeOutbox(outbox: OutboxInfo | undefined, now: number): string | null {
  if (!outbox?.present) return null
  if (outbox.state === 'dead') {
    return 'A report failed to submit — download it as a zip below.'
  }
  if (typeof outbox.nextAt === 'number') {
    if (outbox.nextAt <= now) return '1 report queued — retrying now'
    const mins = Math.max(1, Math.round((outbox.nextAt - now) / 60_000))
    return `1 report queued — next retry in ~${mins}m`
  }
  return '1 report queued — retrying automatically'
}

/** Button label after a successful SUBMIT round-trip. */
export function describeSubmitSuccess(data: SubmitOutcomeData): string {
  // No ✓ dingbat — §3 retires all emoji; the popup conveys success with the
  // redrawn `check` line-icon swapped onto the button (see main.ts markSuccess).
  if (data.status === 'queued') return 'Queued — will retry automatically'
  const bugId = data.bugs?.[0]?.id
  if (bugId) return `Submitted — bug #${bugId.slice(-6)}`
  return data.review ? 'Submitted for review' : 'Submitted'
}

const API_ERROR_KINDS = new Set([
  'auth',
  'forbidden',
  'validation',
  'conflict',
  'rate-limited',
  'server',
  'network',
])

/**
 * Human copy for a failed SUBMIT. The background encodes ApiErrors as
 * "kind:message"; anything else passes through unchanged.
 */
export function describeSubmitError(error: string): string {
  const idx = error.indexOf(':')
  const kind = idx === -1 ? '' : error.slice(0, idx)
  const message = idx === -1 ? error : error.slice(idx + 1)
  if (!API_ERROR_KINDS.has(kind)) return error
  switch (kind) {
    case 'auth':
      return 'API key rejected — open Options and check it.'
    case 'forbidden':
      return 'No access to the configured project — open Options and re-pick it.'
    case 'network':
      return "Couldn't reach Orbiter — check your connection."
    default:
      return message
  }
}
