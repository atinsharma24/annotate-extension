// tests/unit/popup.test.ts
import { describe, it, expect } from 'vitest'
import {
  countAnnotations,
  describeStatus,
  stateFromResponse,
  describeOutbox,
  describeSubmitSuccess,
  describeSubmitError,
  canSubmit,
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

  it('surfaces the stored lastError on the dead branch so the user learns WHY', () => {
    const line = describeOutbox(queued({ state: 'dead', nextAt: null, lastError: 'No access to project' }), NOW)
    expect(line).toContain('No access to project')
  })
})

describe('canSubmit', () => {
  it('is false with no explicit pick (placeholder / loading / empty state)', () => {
    expect(canSubmit('')).toBe(false)
    expect(canSubmit(undefined)).toBe(false)
    expect(canSubmit(null)).toBe(false)
  })

  it('is true once a project id is selected', () => {
    expect(canSubmit('a1b2c3d4e5f6a1b2c3d4e5f6')).toBe(true)
  })
})

describe('describeSubmitSuccess', () => {
  it('shows the created bug short id', () => {
    expect(
      describeSubmitSuccess({ status: 'submitted', bugs: [{ id: 'abc123def456', title: 'T' }] }),
    ).toBe('Submitted — bug #def456')
  })

  it('handles a submit with no bug detail', () => {
    expect(describeSubmitSuccess({ status: 'submitted' })).toBe('Submitted')
  })

  it('describes a review-inbox submit', () => {
    expect(
      describeSubmitSuccess({ status: 'submitted', bugs: [], review: true }),
    ).toBe('Submitted for review')
  })

  it('describes the queued outcome', () => {
    expect(describeSubmitSuccess({ status: 'queued', nextRetryAt: 1 })).toContain('Queued')
  })
})

describe('describeSubmitError', () => {
  it('maps auth errors to options guidance', () => {
    expect(describeSubmitError('auth:Invalid API key')).toContain('open Options')
  })

  it('maps forbidden errors to the inline re-pick prompt (not an Options round-trip)', () => {
    const copy = describeSubmitError('forbidden:no access')
    expect(copy).toContain('pick another')
    expect(copy).not.toContain('Options')
  })

  it('maps too-large to export-as-zip guidance', () => {
    expect(describeSubmitError('too-large:HTTP 413')).toContain('export it as a zip')
  })

  it('maps conflict to an already-submitted note', () => {
    expect(describeSubmitError('conflict:duplicate')).toBe('Already submitted.')
  })

  it('gives actionable validation copy with the plumbed reason appended', () => {
    const copy = describeSubmitError('validation:points exceeds 10000')
    expect(copy).toContain('Export it as a zip')
    expect(copy).toContain('points exceeds 10000')
  })

  it('gives actionable validation copy even with no detail', () => {
    expect(describeSubmitError('validation:')).toContain('Export it as a zip')
  })

  it('passes unknown errors through unchanged', () => {
    expect(describeSubmitError('Error: Nothing to submit')).toBe('Error: Nothing to submit')
  })
})
