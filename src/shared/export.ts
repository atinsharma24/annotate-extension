// src/shared/export.ts
import type { Session, PageEntry } from './types'

/**
 * Human-facing page id assigned at EXPORT time from array order: `page-01`,
 * `page-02`, … Internal `page_id`s are opaque + unique (per-tab/per-visit); the
 * bundle renumbers them so screenshots, annotations.json, and notes.md all read
 * as a clean 1..N sequence. bundle.ts MUST use this same helper for PNG
 * filenames so the two can never drift. Callers pass the pages in FINAL export
 * order (i.e. post-pruning). E/N/D ids are NOT renumbered — their badges are
 * burned into the screenshots.
 */
export function exportPageId(index: number): string {
  return `page-${String(index + 1).padStart(2, '0')}`
}

export function buildAnnotationsJson(s: Session): string {
  return JSON.stringify({
    schema_version: '1.1',
    session_id: s.id,
    created_at: s.created_at,
    pages: s.pages.map((p, i) => ({
      ...p,
      page_id: exportPageId(i),
      screenshot: p.screenshot ? `screenshots/${exportPageId(i)}.png` : null,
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
  s.pages.forEach((p, i) => {
    if (p.notes.length === 0) return
    // Heading uses the export-time page number (array index) so it matches the
    // page_id in annotations.json and the screenshot filename for the same page.
    parts.push(`## ${exportPageId(i)} — ${p.title}`, '', `<${p.url}>`, '')
    parts.push(...p.notes.map((n) => noteLine(p, n)), '')
  })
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
