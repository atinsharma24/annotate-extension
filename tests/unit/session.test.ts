// tests/unit/session.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { __resetChromeStore } from '../setup'
import {
  createSession, loadSession, saveSession, discardSession,
  ensurePageEntry, nextId,
} from '../../src/shared/session'

describe('session store', () => {
  beforeEach(() => __resetChromeStore())

  it('creates and loads a session', async () => {
    const s = await createSession()
    expect(s.status).toBe('active')
    expect((await loadSession())?.id).toBe(s.id)
  })

  it('loadSession returns null when none exists', async () => {
    expect(await loadSession()).toBeNull()
  })

  it('discard removes the session', async () => {
    await createSession()
    await discardSession()
    expect(await loadSession()).toBeNull()
  })

  it('ensurePageEntry creates one entry per url visit and numbers pages', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, pages: [] }
    const p1 = ensurePageEntry(s, 'https://a.com/', 'A')
    expect(p1.page_id).toBe('page-01')
    expect(ensurePageEntry(s, 'https://a.com/', 'A')).toBe(p1) // same current page → same entry
    const p2 = ensurePageEntry(s, 'https://a.com/pricing', 'P')
    expect(p2.page_id).toBe('page-02')
    // returning to a previously-seen URL after navigating away = NEW entry (PRD: state may differ)
    const p3 = ensurePageEntry(s, 'https://a.com/', 'A')
    expect(p3.page_id).toBe('page-03')
  })

  it('nextId numbers per kind across all pages', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, pages: [] }
    const p1 = ensurePageEntry(s, 'https://a.com/', 'A')
    p1.elements.push({ id: nextId(s, 'E') } as never)
    const p2 = ensurePageEntry(s, 'https://a.com/b', 'B')
    expect(nextId(s, 'E')).toBe('E2')
    expect(nextId(s, 'N')).toBe('N1')
  })

  it('nextId never collides after removals', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, pages: [] }
    const p = ensurePageEntry(s, 'https://a.com/', 'A')
    p.elements.push({ id: 'E1' } as never, { id: 'E2' } as never)
    p.elements.splice(0, 1) // unpin E1; E2 remains
    expect(nextId(s, 'E')).toBe('E3')
  })
})
