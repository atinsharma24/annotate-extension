// src/shared/export.ts
import type { Session, PageEntry, SessionEnvironment } from './types'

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
    schema_version: '1.3',
    session_id: s.id,
    created_at: s.created_at,
    environment: s.environment ?? null,
    pages: s.pages.map((p, i) => ({
      ...p,
      page_id: exportPageId(i),
      screenshot: p.screenshot ? `screenshots/${exportPageId(i)}.png` : null,
    })),
  }, null, 2)
}

/** Where a page's screenshot ended up (R2 key + fetchable URL, or inline data URL). */
export interface ScreenshotUpload {
  file_key: string
  url: string
}

export interface SubmissionPage extends Omit<PageEntry, 'screenshot'> {
  screenshot: ScreenshotUpload | null
}

export interface SubmissionBundle {
  schema_version: '1.3'
  session_id: string
  created_at: string
  environment: SessionEnvironment | null
  pages: SubmissionPage[]
}

/**
 * The POST body for Orbiter intake: identical to the zip's annotations.json
 * except screenshots are `{file_key, url}` refs to already-uploaded images
 * (never base64 in the R2 path), keeping the bundle KBs. `uploads` is keyed
 * by INTERNAL page_id; exported pages are renumbered like the zip.
 */
export function buildSubmissionPayload(
  s: Session,
  uploads: Record<string, ScreenshotUpload>,
): SubmissionBundle {
  return {
    schema_version: '1.3',
    session_id: s.id,
    created_at: s.created_at,
    environment: s.environment ?? null,
    pages: s.pages.map((p, i) => ({
      ...p,
      page_id: exportPageId(i),
      screenshot: uploads[p.page_id] ?? null,
    })),
  }
}

function noteLine(p: PageEntry, n: PageEntry['notes'][number]): string {
  const pri = n.priority ? ` [P${n.priority}]` : ''
  if (n.attached_to) {
    const el = p.elements.find((e) => e.id === n.attached_to)
    const ref = el ? ` \`${el.selector}\` — “${el.text_excerpt}”` : ''
    return `- **${n.id}**${pri} (on ${n.attached_to}${ref}): ${n.text}`
  }
  return `- **${n.id}**${pri} (floating): ${n.text}`
}

export function buildNotesMd(s: Session): string {
  const parts = [`# Feedback notes — session ${s.id}`, '']

  // Priorities summary (P1 → P2 → P3, document order within a level). Emitted
  // right after the H1 and only when at least one prioritized note exists.
  const prioritized: { priority: 1 | 2 | 3; pageId: string; id: string; text: string }[] = []
  s.pages.forEach((p, i) => {
    const pageId = exportPageId(i)
    for (const n of p.notes) {
      if (n.priority) prioritized.push({ priority: n.priority, pageId, id: n.id, text: n.text })
    }
  })
  if (prioritized.length) {
    // Stable sort keeps document order within each priority level.
    prioritized.sort((a, b) => a.priority - b.priority)
    parts.push('## Priorities', '')
    for (const item of prioritized) {
      parts.push(`- P${item.priority} · ${item.pageId} · ${item.id}: ${item.text.slice(0, 80)}`)
    }
    parts.push('')
  }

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
