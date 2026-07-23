// src/shared/types.ts
export interface BBox { x: number; y: number; w: number; h: number }

export interface PinnedElement {
  id: string                      // "E1"
  selector: string
  tag: string
  element_id: string | null
  classes: string[]
  bbox_viewport: BBox
  bbox_document: BBox
  text_excerpt: string            // first ~120 chars of innerText
  computed_css: Record<string, string>
  parent_layout: Record<string, string>
  stale?: boolean
}

export type DrawTool = 'rect' | 'ellipse' | 'arrow' | 'highlight' | 'pen'

export interface Drawing {
  id: string                      // "D1"
  type: DrawTool
  color: string
  points: [number, number][]      // document coordinates
}

export interface Note {
  id: string                      // "N1"
  attached_to: string | null      // element id or null
  anchor?: { x: number; y: number } // document coords, floating notes only
  text: string
  priority?: 1 | 2 | 3            // 1 = highest; absent when unset
}

export interface PageEntry {
  page_id: string                 // "page-01"
  url: string
  title: string
  captured_at: string | null      // null until Capture
  viewport: { width: number; height: number; dpr: number } | null
  scroll: { x: number; y: number } | null                    // scrollX/Y at capture (v1.3)
  document_size: { width: number; height: number } | null    // full document extent (v1.3)
  screenshot: string | null       // "screenshots/page-01.png" in export; data-URL in storage
  elements: PinnedElement[]
  drawings: Drawing[]
  notes: Note[]
}

/** Client environment captured once at session start (v1.3). */
export interface SessionEnvironment {
  user_agent: string
  platform: string
  language: string
  screen: { width: number; height: number }
  dpr: number
  extension_version: string
  captured_at: string
}

export interface Session {
  id: string
  created_at: string
  status: 'active' | 'publishing'
  environment: SessionEnvironment | null
  pages: PageEntry[]
}

export type Msg =
  | { kind: 'CAPTURE_PAGE'; pageId: string }
  | { kind: 'START_SESSION' }
  | { kind: 'PUBLISH' }
  | { kind: 'SUBMIT'; projectId: string } // popup → background: submit session to the picked project
  | { kind: 'FETCH_PROJECTS' }    // popup → background: list projects this key can file into (ProjectSummary[])
  | { kind: 'OUTBOX_STATUS' }     // popup → background: queued-report state
  | { kind: 'OUTBOX_DISMISS' }    // popup → background: drop the queued report
  | { kind: 'OUTBOX_EXPORT_ZIP' } // popup → background: download queued report as zip
  | { kind: 'OUTBOX_RETRY'; projectId?: string } // popup → background: retry the queued report (optionally re-targeted)
  | { kind: 'DISCARD' }
  | { kind: 'SESSION_STATUS' }
  | { kind: 'HIDE_CHROME' }
  | { kind: 'SHOW_CHROME' }
  // Background → content: the active session ended (published or discarded) from
  // an out-of-tab entry point (the popup). The toolbar path tears down its own
  // overlay locally; this notifies every OTHER annotating tab so no tab is left
  // showing a live overlay bound to a dead session. Content handles it by tearing
  // down + destroying the overlay (which also resets the injection guard).
  | { kind: 'SESSION_ENDED' }

export type MsgResponse =
  | { ok: true; data?: unknown }
  | { ok: false; error: string }
