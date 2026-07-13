// src/shared/session.ts
import type { Session, PageEntry } from './types'

const KEY = 'session'

export async function createSession(): Promise<Session> {
  const s: Session = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    status: 'active',
    pages: [],
  }
  await chrome.storage.local.set({ [KEY]: s })
  return s
}

export async function loadSession(): Promise<Session | null> {
  const { [KEY]: s } = await chrome.storage.local.get(KEY)
  return (s as Session | undefined) ?? null
}

export async function saveSession(s: Session): Promise<void> {
  await chrome.storage.local.set({ [KEY]: s })
}

export async function discardSession(): Promise<void> {
  await chrome.storage.local.remove(KEY)
}

/** Current page = last entry iff same URL; otherwise append a new numbered entry. */
export function ensurePageEntry(s: Session, url: string, title: string): PageEntry {
  const last = s.pages[s.pages.length - 1]
  if (last && last.url === url) return last
  const entry: PageEntry = {
    page_id: `page-${String(s.pages.length + 1).padStart(2, '0')}`,
    url, title,
    captured_at: null, viewport: null, screenshot: null,
    elements: [], drawings: [], notes: [],
  }
  s.pages.push(entry)
  return entry
}

export function nextId(s: Session, kind: 'E' | 'D' | 'N'): string {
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
