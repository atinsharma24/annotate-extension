// src/shared/export.ts
import type { Session, PageEntry } from './types'

export function buildAnnotationsJson(s: Session): string {
  return JSON.stringify({
    schema_version: '1.1',
    session_id: s.id,
    created_at: s.created_at,
    pages: s.pages.map((p) => ({
      ...p,
      screenshot: p.screenshot ? `screenshots/${p.page_id}.png` : null,
    })),
  }, null, 2)
}

function noteLine(p: PageEntry, n: PageEntry['notes'][number]): string {
  if (n.attached_to) {
    const el = p.elements.find((e) => e.id === n.attached_to)
    const ref = el ? ` \`${el.selector}\` — “${el.text_excerpt}”` : ''
    return `- **${n.id}** (on ${n.attached_to}${ref}): ${n.text}`
  }
  return `- **${n.id}** (floating): ${n.text}`
}

export function buildNotesMd(s: Session): string {
  const parts = [`# Feedback notes — session ${s.id}`, '']
  for (const p of s.pages) {
    if (p.notes.length === 0) continue
    parts.push(`## ${p.page_id} — ${p.title}`, '', `<${p.url}>`, '')
    parts.push(...p.notes.map((n) => noteLine(p, n)), '')
  }
  return parts.join('\n')
}

export function buildManifest(s: Session, extVersion: string): string {
  return JSON.stringify({
    session_id: s.id,
    created_at: s.created_at,
    page_count: s.pages.length,
    extension_version: extVersion,
  }, null, 2)
}
