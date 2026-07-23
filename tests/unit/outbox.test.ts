// tests/unit/outbox.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { __resetChromeStore } from '../setup'
import {
  loadOutbox,
  saveOutbox,
  clearOutbox,
  nextDelayMs,
  markFailure,
  reconcileAlarmWhen,
  isSameJob,
  isDue,
  BACKOFF_MINUTES,
  MAX_ATTEMPTS,
  OUTBOX_HEARTBEAT_MINUTES,
  type OutboxJob,
} from '../../src/background/outbox'
import type { Session } from '../../src/shared/types'

const SNAPSHOT: Session = {
  id: 'sess-1',
  created_at: '2026-07-16T00:00:00.000Z',
  status: 'publishing',
  environment: null,
  pages: [],
}

function job(over: Partial<OutboxJob> = {}): OutboxJob {
  return {
    sessionSnapshot: SNAPSHOT,
    projectId: 'p1',
    uploaded: {},
    attempts: 0,
    nextAt: null,
    state: 'queued',
    lastError: '',
    ...over,
  }
}

describe('nextDelayMs', () => {
  it('follows the backoff schedule in minutes', () => {
    expect(BACKOFF_MINUTES).toEqual([1, 5, 15, 60, 360, 1440])
    expect(nextDelayMs(1)).toBe(60_000)
    expect(nextDelayMs(2)).toBe(5 * 60_000)
    expect(nextDelayMs(6)).toBe(1440 * 60_000)
  })

  it('gives up after the schedule is exhausted', () => {
    expect(nextDelayMs(MAX_ATTEMPTS + 1)).toBeNull()
  })
})

describe('markFailure', () => {
  const NOW = 1_000_000

  it('schedules the next retry for a retryable error', () => {
    const next = markFailure(job(), { message: 'HTTP 503', retryable: true }, NOW)
    expect(next.state).toBe('queued')
    expect(next.attempts).toBe(1)
    expect(next.nextAt).toBe(NOW + 60_000)
    expect(next.lastError).toBe('HTTP 503')
  })

  it('backs off further on repeated failures', () => {
    const next = markFailure(job({ attempts: 1 }), { message: 'x', retryable: true }, NOW)
    expect(next.nextAt).toBe(NOW + 5 * 60_000)
  })

  it('dead-letters immediately on a non-retryable error', () => {
    const next = markFailure(job({ attempts: 2 }), { message: 'key revoked', retryable: false }, NOW)
    expect(next.state).toBe('dead')
    expect(next.nextAt).toBeNull()
    expect(next.lastError).toBe('key revoked')
  })

  it('dead-letters after exhausting the backoff budget', () => {
    const next = markFailure(job({ attempts: MAX_ATTEMPTS }), { message: 'x', retryable: true }, NOW)
    expect(next.state).toBe('dead')
    expect(next.attempts).toBe(MAX_ATTEMPTS + 1)
  })
})

describe('reconcileAlarmWhen', () => {
  const NOW = 1_000_000

  it('returns null when there is no job', () => {
    expect(reconcileAlarmWhen(null, NOW)).toBeNull()
  })

  it('returns null for a dead job (never re-arm)', () => {
    expect(reconcileAlarmWhen(job({ state: 'dead', nextAt: null }), NOW)).toBeNull()
  })

  it('honors a future nextAt as-is', () => {
    expect(reconcileAlarmWhen(job({ nextAt: NOW + 60_000 }), NOW)).toBe(NOW + 60_000)
  })

  it('fires shortly after now for a queued job whose nextAt already passed (stranded retry)', () => {
    expect(reconcileAlarmWhen(job({ nextAt: NOW - 5 }), NOW)).toBe(NOW + 5_000)
  })

  it('fires shortly after now for a queued job with no nextAt', () => {
    expect(reconcileAlarmWhen(job({ nextAt: null }), NOW)).toBe(NOW + 5_000)
  })
})

describe('heartbeat retry gating (isDue)', () => {
  const NOW = 1_000_000

  it('exposes a 1-minute heartbeat period (Chrome packed-production floor)', () => {
    expect(OUTBOX_HEARTBEAT_MINUTES).toBe(1)
  })

  it('does NOT fire for a queued job whose nextAt is still in the future (backoff respected)', () => {
    expect(isDue(job({ nextAt: NOW + 60_000 }), NOW)).toBe(false)
  })

  it('fires for a queued job whose nextAt has passed', () => {
    expect(isDue(job({ nextAt: NOW - 1 }), NOW)).toBe(true)
    expect(isDue(job({ nextAt: NOW }), NOW)).toBe(true)
  })

  it('fires for a queued job with no nextAt (retry-now)', () => {
    expect(isDue(job({ nextAt: null }), NOW)).toBe(true)
  })

  it('never fires for a dead or absent job', () => {
    expect(isDue(job({ state: 'dead', nextAt: null }), NOW)).toBe(false)
    expect(isDue(null, NOW)).toBe(false)
  })
})

describe('isSameJob', () => {
  it('matches on session id, not object identity', () => {
    const a = job()
    expect(isSameJob(a, { ...a, attempts: 99 })).toBe(true)
  })

  it('is false against null (dismissed slot)', () => {
    expect(isSameJob(job(), null)).toBe(false)
  })

  it('is false against a different session (replaced slot)', () => {
    const other = job({ sessionSnapshot: { ...SNAPSHOT, id: 'sess-2' } })
    expect(isSameJob(job(), other)).toBe(false)
  })
})

describe('outbox storage', () => {
  beforeEach(() => __resetChromeStore())

  it('round-trips and clears a job', async () => {
    expect(await loadOutbox()).toBeNull()
    const j = job({ attempts: 2, lastError: 'net' })
    await saveOutbox(j)
    expect(await loadOutbox()).toEqual(j)
    await clearOutbox()
    expect(await loadOutbox()).toBeNull()
  })
})
