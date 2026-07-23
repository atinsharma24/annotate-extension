// src/shared/session.ts
import type { Session, PageEntry, SessionEnvironment } from './types'

const KEY = 'session'
const CORRUPT_BACKUP_KEY = 'session_corrupt_backup'

/**
 * Minimal structural validation of a persisted session. Guards against a
 * corrupted / partially-written storage value being blind-cast into the app
 * (design §5). Deep field validation is intentionally shallow — enough to trust
 * the shape the rest of the code indexes into.
 */
function isValidSession(v: unknown): v is Session {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  if (typeof s.id !== 'string') return false
  if (typeof s.created_at !== 'string') return false
  if (s.status !== 'active' && s.status !== 'publishing') return false
  if (!Array.isArray(s.pages)) return false
  for (const p of s.pages) {
    if (typeof p !== 'object' || p === null) return false
    const pe = p as Record<string, unknown>
    if (typeof pe.page_id !== 'string') return false
    if (typeof pe.url !== 'string') return false
    if (!Array.isArray(pe.elements)) return false
    if (!Array.isArray(pe.drawings)) return false
    if (!Array.isArray(pe.notes)) return false
  }
  return true
}

export async function createSession(
  environment: SessionEnvironment | null = null,
): Promise<Session> {
  const s: Session = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    status: 'active',
    environment,
    pages: [],
  }
  await chrome.storage.local.set({ [KEY]: s })
  return s
}

export async function loadSession(): Promise<Session | null> {
  const { [KEY]: s } = await chrome.storage.local.get(KEY)
  if (s === undefined || s === null) return null
  if (!isValidSession(s)) {
    // Corruption guard: quarantine the raw value for manual recovery, drop the
    // poisoned key, and degrade gracefully — the next icon click starts fresh.
    try {
      await chrome.storage.local.set({ [CORRUPT_BACKUP_KEY]: s })
    } catch {
      // Best-effort backup; proceed with removal regardless.
    }
    await chrome.storage.local.remove(KEY)
    console.warn('[annotate] corrupt session discarded; raw value backed up to', CORRUPT_BACKUP_KEY)
    return null
  }
  // Defensive deep copy: callers (notably PageSession.flush) treat the loaded
  // session as an INDEPENDENT snapshot from another writer, distinct from their
  // own in-memory session. The Chrome storage API already structured-clones on
  // get; cloning here makes that contract explicit and hold under any backing
  // store (e.g. test stubs that hand back the live reference).
  const clone = structuredClone(s)
  // Back-compat: a live pre-1.3 stored session lacks the v1.3 fields; normalize
  // to the current shape so downstream code can index without existence checks.
  clone.environment ??= null
  for (const p of clone.pages) {
    p.scroll ??= null
    p.document_size ??= null
  }
  return clone
}

export async function saveSession(s: Session): Promise<void> {
  await chrome.storage.local.set({ [KEY]: s })
}

export async function discardSession(): Promise<void> {
  await chrome.storage.local.remove(KEY)
}

/**
 * Opaque, collision-resistant page id minted at entry creation, e.g.
 * `p1a2b3c-4d5e`. Deliberately NOT the pretty `page-NN` sequence: two tabs (or a
 * same-URL revisit) each get a distinct entry so their annotations never share
 * storage. The human-facing `page-01`, `page-02`, … numbering is assigned at
 * EXPORT time by array order (see shared/export.ts `exportPageId`). Runtime
 * time/randomness is acceptable here — this is extension runtime code, not a
 * deterministic workflow.
 */
function makePageId(): string {
  return 'p' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
}

/**
 * Append a fresh page entry (opaque unique id) for `url` and return it. Reuse of
 * an existing entry is decided by the caller: PageSession keys entries by URL
 * (v1.4), rebinding to an existing entry when one exists and only calling this
 * for a URL the session has never seen.
 */
export function createPageEntry(s: Session, url: string, title: string): PageEntry {
  const entry: PageEntry = {
    page_id: makePageId(),
    url, title,
    captured_at: null, viewport: null, scroll: null, document_size: null, screenshot: null,
    build: null, environment: null, console_log: null,
    elements: [], drawings: [], notes: [],
  }
  s.pages.push(entry)
  return entry
}

export function nextId(s: Session, kind: 'E' | 'D' | 'N'): string {
  // ACCEPTED LIMIT: E/N/D ids are session-scoped (max suffix + 1) and computed
  // from the in-memory session, so two tabs annotating within the same ~500ms
  // flush window can both mint e.g. "E3" before either flush lands. Rare during
  // real dogfooding; revisit (per-tab id prefixes) only if it actually bites.
  const field = { E: 'elements', D: 'drawings', N: 'notes' }[kind] as 'elements' | 'drawings' | 'notes'
  // Max existing numeric suffix (not count): ids must never collide after removals.
  let max = 0
  for (const p of s.pages) {
    for (const item of p[field]) {
      const m = /^([EDN])(\d+)$/.exec((item as { id: string }).id)
      if (m && m[1] === kind) max = Math.max(max, Number(m[2]))
    }
  }
  return `${kind}${max + 1}`
}
