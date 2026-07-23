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
  // Collector entries (excluding warnings) observed in the 10s before this note
  // was committed — lets triage tell "cosmetic complaint" from "something broke
  // while they were looking". Absent on notes from pre-v1.6 sessions.
  errors_in_last_10s?: number
}

// --- v1.6 context fields (schema 1.3) ---------------------------------------

export type LogKind =
  | 'console.error'
  | 'console.warn'
  | 'uncaught'
  | 'unhandledrejection'
  | 'network'

/** One collector ring-buffer entry. Never carries bodies/headers; URLs are
 *  query-stripped and messages capped at 500 chars (privacy guards). */
export interface LogEntry {
  ts: string                      // ISO timestamp
  kind: LogKind
  message: string
  stack?: string
  url?: string                    // network entries; query string stripped
  status?: number                 // network entries; absent on pure network failure
  method?: string
  duration_ms?: number
}

/** Which build the page identified itself as (meta tag first, then
 *  window.__BUILD_SHA__ — see CAPTURE.md). */
export interface BuildInfo {
  sha: string | null
  source: 'meta' | 'window' | null
}

export type Environment = 'local' | 'preview' | 'staging' | 'production' | 'unknown'

/** Options-page config: hostname lists for staging/production classification. */
export interface EnvConfig {
  staging: string[]
  production: string[]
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
  // v1.6 capture-owned context fields (stamped by the background at capture,
  // carried through BOTH merge paths like screenshot/captured_at/viewport).
  // Optional-typed so sessions stored by older builds keep loading; export
  // defaults them to null.
  build?: BuildInfo | null        // null until capture
  environment?: Environment | null // null until capture (backfilled at publish)
  console_log?: LogEntry[] | null // null = collector unavailable; [] = quiet page
  collector_error?: string        // set when console_log is null because collection failed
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
  | { kind: 'CAPTURE_PAGE'; pageId: string; fullPage?: boolean }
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
