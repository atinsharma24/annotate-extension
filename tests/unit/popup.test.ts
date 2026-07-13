// tests/unit/popup.test.ts
import { describe, it, expect } from 'vitest'
import {
  countAnnotations,
  describeStatus,
  stateFromResponse,
  type StatusData,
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
