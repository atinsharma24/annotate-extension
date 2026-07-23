// tests/unit/session.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { __resetChromeStore } from '../setup'
import {
  createSession, loadSession, saveSession, discardSession,
  createPageEntry, nextId,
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

  it('quarantines a corrupt session and returns null', async () => {
    const garbage = 'not-a-session'
    await chrome.storage.local.set({ session: garbage })
    expect(await loadSession()).toBeNull()
    const { session_corrupt_backup: backup } =
      await chrome.storage.local.get('session_corrupt_backup')
    expect(backup).toBe(garbage)
    // The poisoned key is cleared so the next icon click starts fresh.
    const { session } = await chrome.storage.local.get('session')
    expect(session).toBeUndefined()
  })

  it('loads a structurally valid session unchanged', async () => {
    const s = await createSession()
    const loaded = await loadSession()
    expect(loaded?.id).toBe(s.id)
    // No spurious quarantine for a valid session.
    const { session_corrupt_backup: backup } =
      await chrome.storage.local.get('session_corrupt_backup')
    expect(backup).toBeUndefined()
  })

  it('stores the environment passed at creation and defaults it to null', async () => {
    const env = {
      user_agent: 'UA', platform: 'MacIntel', language: 'en-US',
      screen: { width: 1512, height: 982 }, dpr: 2,
      extension_version: '0.2.0', captured_at: '2026-07-16T00:00:00.000Z',
    }
    await createSession(env)
    expect((await loadSession())?.environment).toEqual(env)
    await discardSession()
    await createSession()
    expect((await loadSession())?.environment).toBeNull()
  })

  it('normalizes a stored pre-1.3 session to the current shape on load', async () => {
    // A live session persisted by v1.2: no environment, no scroll/document_size.
    const legacy = {
      id: 'legacy', created_at: '2026-07-01T00:00:00.000Z', status: 'active',
      pages: [{ page_id: 'p1-abcd', url: 'https://a.com/', title: 'A',
        captured_at: null, viewport: null, screenshot: null,
        elements: [], drawings: [], notes: [] }],
    }
    await chrome.storage.local.set({ session: legacy })
    const loaded = await loadSession()
    expect(loaded).not.toBeNull() // the 1.2 shape still passes the corruption guard
    expect(loaded!.environment).toBeNull()
    expect(loaded!.pages[0]!.scroll).toBeNull()
    expect(loaded!.pages[0]!.document_size).toBeNull()
  })

  it('createPageEntry always appends a fresh entry with an opaque unique id', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, environment: null, pages: [] }
    const p1 = createPageEntry(s, 'https://a.com/', 'A')
    // Opaque id (NOT the pretty page-NN sequence): `p<base36>-<4 base36 chars>`.
    expect(p1.page_id).toMatch(/^p[0-9a-z]+-[0-9a-z]{4}$/)
    expect(p1.page_id).not.toMatch(/^page-\d+$/)
    // Same URL again = a NEW, distinct entry (no reuse-by-URL heuristic anymore).
    const p1b = createPageEntry(s, 'https://a.com/', 'A')
    expect(p1b).not.toBe(p1)
    const p2 = createPageEntry(s, 'https://a.com/pricing', 'P')
    const p3 = createPageEntry(s, 'https://a.com/', 'A')
    const ids = [p1, p1b, p2, p3].map((p) => p.page_id)
    expect(new Set(ids).size).toBe(4) // all unique
    expect(s.pages).toHaveLength(4)
  })

  it('nextId numbers per kind across all pages', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, environment: null, pages: [] }
    const p1 = createPageEntry(s, 'https://a.com/', 'A')
    p1.elements.push({ id: nextId(s, 'E') } as never)
    createPageEntry(s, 'https://a.com/b', 'B')
    expect(nextId(s, 'E')).toBe('E2')
    expect(nextId(s, 'N')).toBe('N1')
  })

  it('nextId never collides after removals', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, environment: null, pages: [] }
    const p = createPageEntry(s, 'https://a.com/', 'A')
    p.elements.push({ id: 'E1' } as never, { id: 'E2' } as never)
    p.elements.splice(0, 1) // unpin E1; E2 remains
    expect(nextId(s, 'E')).toBe('E3')
  })
})
