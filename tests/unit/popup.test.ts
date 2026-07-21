// tests/unit/popup.test.ts
import { describe, it, expect } from 'vitest'
import {
  countAnnotations,
  describeStatus,
  stateFromResponse,
  describeOutbox,
  describeSubmitSuccess,
  describeSubmitError,
  type StatusData,
  type OutboxInfo,
} from '../../src/popup/render'
import type { MsgResponse } from '../../src/shared/types'

const status = (over: Partial<StatusData> = {}): StatusData => ({
  active: true,
  pageCount: 2,
  annotationCounts: { elements: 3, drawings: 1, notes: 2 },
  ...over,
})

describe('countAnnotations', () => {
  it('sums elements + drawings + notes', () => {
    expect(countAnnotations(status())).toBe(6)
  })

  it('treats missing counts as zero', () => {
    expect(countAnnotations({ active: true })).toBe(0)
  })
})

describe('describeStatus', () => {
  it('renders page + annotation totals', () => {
    expect(describeStatus(status())).toBe('Session active — 2 pages · 6 annotations')
  })

  it('singularizes one page and one annotation', () => {
    const data = status({ pageCount: 1, annotationCounts: { elements: 1, drawings: 0, notes: 0 } })
    expect(describeStatus(data)).toBe('Session active — 1 page · 1 annotation')
  })

  it('handles an empty active session', () => {
    const data = status({ pageCount: 0, annotationCounts: { elements: 0, drawings: 0, notes: 0 } })
    expect(describeStatus(data)).toBe('Session active — 0 pages · 0 annotations')
  })
})

describe('stateFromResponse', () => {
  it('maps an active session to "active"', () => {
    const res: MsgResponse = { ok: true, data: status() }
    expect(stateFromResponse(res)).toBe('active')
  })

  it('maps an inactive status to "none"', () => {
    const res: MsgResponse = { ok: true, data: { active: false } }
    expect(stateFromResponse(res)).toBe('none')
  })

  it('maps ok with no data to "none"', () => {
    const res: MsgResponse = { ok: true }
    expect(stateFromResponse(res)).toBe('none')
  })

  it('maps a restricted error to "restricted"', () => {
    const res: MsgResponse = { ok: false, error: 'restricted' }
    expect(stateFromResponse(res)).toBe('restricted')
  })

  it('falls back to "none" for other errors', () => {
    const res: MsgResponse = { ok: false, error: 'No active tab' }
    expect(stateFromResponse(res)).toBe('none')
  })
})

describe('describeOutbox', () => {
  const NOW = 10 * 60_000
  const queued = (over: Partial<OutboxInfo> = {}): OutboxInfo => ({
    present: true,
    state: 'queued',
    attempts: 1,
    nextAt: NOW + 5 * 60_000,
    lastError: 'HTTP 503',
    ...over,
  })

  it('returns null when no report is queued', () => {
    expect(describeOutbox(undefined, NOW)).toBeNull()
    expect(describeOutbox({ present: false }, NOW)).toBeNull()
  })

  it('shows minutes until the next retry', () => {
    expect(describeOutbox(queued(), NOW)).toBe('1 report queued — next retry in ~5m')
  })

  it('shows "retrying now" for an overdue retry', () => {
    expect(describeOutbox(queued({ nextAt: NOW - 1000 }), NOW)).toBe('1 report queued — retrying now')
  })

  it('flags a dead-lettered report', () => {
    expect(describeOutbox(queued({ state: 'dead', nextAt: null }), NOW)).toContain('failed to submit')
  })
})

describe('describeSubmitSuccess', () => {
  it('shows the created bug short id', () => {
    expect(
      describeSubmitSuccess({ status: 'submitted', bugs: [{ id: 'abc123def456', title: 'T' }] }),
    ).toBe('Submitted ✓ — bug #def456')
  })

  it('handles a submit with no bug detail', () => {
    expect(describeSubmitSuccess({ status: 'submitted' })).toBe('Submitted ✓')
  })

  it('describes a review-inbox submit', () => {
    expect(
      describeSubmitSuccess({ status: 'submitted', bugs: [], review: true }),
    ).toBe('Submitted for review ✓')
  })

  it('describes the queued outcome', () => {
    expect(describeSubmitSuccess({ status: 'queued', nextRetryAt: 1 })).toContain('Queued')
  })
})

describe('describeSubmitError', () => {
  it('maps auth errors to options guidance', () => {
    expect(describeSubmitError('auth:Invalid API key')).toContain('open Options')
  })

  it('maps forbidden errors to project re-pick guidance', () => {
    expect(describeSubmitError('forbidden:no access')).toContain('re-pick')
  })

  it('unwraps other known kinds to their message', () => {
    expect(describeSubmitError('validation:bundle too big')).toBe('bundle too big')
  })

  it('passes unknown errors through unchanged', () => {
    expect(describeSubmitError('Error: Nothing to submit')).toBe('Error: Nothing to submit')
  })
})
