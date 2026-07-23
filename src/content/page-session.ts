// src/content/page-session.ts
// Live, in-memory view of the active session focused on the CURRENT page entry.
// Mode controllers mutate through it; mutations mark the session dirty and
// schedule a debounced flush to chrome.storage.local (design §2 "write cadence":
// ~500 ms debounce + flush on visibilitychange/pagehide, handled by the caller).
import type { Session, PageEntry, Note, Drawing, PinnedElement } from '../shared/types'
import { loadSession, saveSession, createPageEntry, nextId } from '../shared/session'

const FLUSH_DEBOUNCE_MS = 500

/**
 * Find the entry for `url` in a page list — LAST match wins. Feedback belongs to
 * the page (v1.4): leaving a URL hides its annotations, returning shows them
 * again, so any URL already in the session is REBOUND rather than forked into a
 * fresh entry. Last-match is deliberate: legacy sessions (pre-v1.4 always-append)
 * can hold several entries for one URL, and the most recent is the one to adopt.
 */
function findLastByUrl(pages: PageEntry[], url: string): PageEntry | undefined {
  for (let i = pages.length - 1; i >= 0; i--) {
    if (pages[i]!.url === url) return pages[i]
  }
  return undefined
}

export class PageSession {
  /** Live reference to the whole session (all pages). */
  readonly session: Session
  /** Live reference to the current page entry (a member of session.pages). */
  page: PageEntry

  private timer: ReturnType<typeof setTimeout> | null = null
  /**
   * page_ids THIS tab has bound (created OR rebound). URL-keying means an entry
   * is keyed to its URL, not to one tab: two tabs on the same URL — or a revisit
   * — REBIND to the same entry (same page = same feedback). flush therefore
   * writes back this tab's bound pages over a fresh storage snapshot; every URL
   * this tab has NOT visited comes from storage untouched. When two tabs are on
   * the same URL they both own that entry — last flush wins for it (accepted:
   * same page, same feedback).
   */
  private readonly owned = new Set<string>()

  private constructor(session: Session, page: PageEntry) {
    this.session = session
    this.page = page
    this.owned.add(page.page_id)
  }

  /**
   * Load the active session (throws if none — the background only injects the
   * content script when a session exists) and bind to a page entry for `url`.
   *
   * URL-keyed continuity: if the loaded session already has an entry for `url`,
   * REBIND to it (annotations restore) — this covers reload, re-injection, and a
   * second tab landing on a page another tab already annotated. Otherwise append
   * a fresh entry. There is no per-tab sessionStorage binding anymore: the URL is
   * the source of truth, and it covers the reload fast-path on its own.
   */
  static async init(url: string, title: string): Promise<PageSession> {
    const session = await loadSession()
    if (!session) throw new Error('[annotate] no active session to attach to')
    const page = findLastByUrl(session.pages, url) ?? createPageEntry(session, url, title)
    return new PageSession(session, page)
  }

  // --- mutations (each marks dirty + schedules a debounced flush) -----------

  addNote(n: Note): void {
    this.page.notes.push(n)
    this.markDirty()
  }

  removeNote(id: string): void {
    this.page.notes = this.page.notes.filter((n) => n.id !== id)
    this.markDirty()
  }

  addDrawing(d: Drawing): void {
    this.page.drawings.push(d)
    this.markDirty()
  }

  undoDrawing(): Drawing | undefined {
    const d = this.page.drawings.pop()
    this.markDirty()
    return d
  }

  addPinned(e: PinnedElement): void {
    this.page.elements.push(e)
    this.markDirty()
  }

  removePinned(id: string): void {
    this.page.elements = this.page.elements.filter((e) => e.id !== id)
    this.markDirty()
  }

  /**
   * Remove a pinned element from `pageId` AND cascade-remove every note whose
   * `attached_to` is that element — a note referencing a deleted element id would
   * be an orphan pointing at a dead anchor. Returns the ids of the notes removed
   * so the caller can rerender the note layer and describe the undo. Used by the
   * undo path and by the panel's element-delete (kept consistent).
   */
  removeElementCascade(pageId: string, id: string): string[] {
    const page = this.session.pages.find((p) => p.page_id === pageId)
    if (!page) return []
    page.elements = page.elements.filter((e) => e.id !== id)
    const removed = page.notes.filter((n) => n.attached_to === id).map((n) => n.id)
    if (removed.length > 0) page.notes = page.notes.filter((n) => n.attached_to !== id)
    this.markDirty()
    return removed
  }

  /**
   * Remove an annotation from ANY page in the session by id (works for the
   * current page too). Used by the session review panel, whose deletes may
   * target pages the user isn't currently on.
   */
  removeFromPage(pageId: string, kind: 'elements' | 'drawings' | 'notes', id: string): void {
    const page = this.session.pages.find((p) => p.page_id === pageId)
    if (!page) return
    if (kind === 'elements') page.elements = page.elements.filter((e) => e.id !== id)
    else if (kind === 'drawings') page.drawings = page.drawings.filter((d) => d.id !== id)
    else page.notes = page.notes.filter((n) => n.id !== id)
    this.markDirty()
  }

  /**
   * Edit a note's text (and optionally its priority) on ANY page in the session
   * (data-only; safe off-page). `priority` is tri-state: omit (undefined) to
   * leave priority untouched, pass 1|2|3 to set it, or null to clear it.
   */
  editNoteInPage(pageId: string, id: string, text: string, priority?: 1 | 2 | 3 | null): void {
    const page = this.session.pages.find((p) => p.page_id === pageId)
    if (!page) return
    const note = page.notes.find((n) => n.id === id)
    if (!note) return
    note.text = text
    if (priority !== undefined) {
      if (priority === null) delete note.priority
      else note.priority = priority
    }
    this.markDirty()
  }

  /** Replace a drawing (matched by id) in the CURRENT page — e.g. after a
   *  drag-move commits new points via the DrawController. */
  updateDrawing(d: Drawing): void {
    const i = this.page.drawings.findIndex((x) => x.id === d.id)
    if (i >= 0) this.page.drawings[i] = d
    this.markDirty()
  }

  /** Next session-scoped id for a kind (E/D/N), stable across rehydration. */
  nextId(kind: 'E' | 'D' | 'N'): string {
    return nextId(this.session, kind)
  }

  // --- persistence ----------------------------------------------------------

  /**
   * Persist now, cancelling any pending debounced flush. This is the single
   * merge point for multiple writers (other tabs + the background):
   *
   *  1. Load a FRESH snapshot from storage (authoritative for every page THIS
   *     tab has not bound, and for background-owned capture fields). If it's gone
   *     (session discarded mid-flight) we do NOT resurrect it.
   *  2. Merge the background-owned capture fields (screenshot/captured_at/
   *     viewport, elements[].stale) from fresh's matching entry INTO each bound
   *     entry — otherwise a post-capture flush would clobber the screenshot with
   *     the stale null we booted with.
   *  3. Build the result FROM fresh with our bound entries substituted in (by
   *     page_id, or appended if fresh doesn't have them yet). Every page this tab
   *     has not bound survives untouched.
   *  4. Adopt the result in place — keep the `this.session` and `this.page`
   *     object identities (controllers hold live references) — and save.
   */
  async flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const fresh = await loadSession()
    if (!fresh) {
      // Session was discarded while a flush was pending — do not recreate it.
      return
    }
    // Build the result FROM fresh (authoritative for every page THIS tab has not
    // bound) and substitute in each page this tab owns. Bound pages carry this
    // tab's authoritative annotations; merge the background-owned capture fields
    // from fresh's matching entry before writing.
    for (const pageId of this.owned) {
      const mine = this.session.pages.find((p) => p.page_id === pageId)
      if (!mine) continue
      this.mergeCaptureFieldsInto(mine, fresh)
      const idx = fresh.pages.findIndex((p) => p.page_id === pageId)
      if (idx >= 0) fresh.pages[idx] = mine // preserve storage order
      else fresh.pages.push(mine)
    }
    // Adopt fresh's page list (other tabs' entries included) without swapping the
    // live session/page object identities the rest of the content script holds.
    this.session.pages = fresh.pages
    await saveSession(this.session)
  }

  /**
   * Copy background-owned capture fields from `stored`'s matching entry into the
   * single in-memory `entry` (match by page_id; elements by id). Annotations on
   * `entry` are the content script's own and are left untouched.
   */
  private mergeCaptureFieldsInto(entry: PageEntry, stored: Session): void {
    const sp = stored.pages.find((p) => p.page_id === entry.page_id)
    if (!sp) return
    entry.screenshot = sp.screenshot
    entry.captured_at = sp.captured_at
    entry.viewport = sp.viewport
    // Intake capture fields (design) are background-owned like screenshot/
    // viewport. Omitting them here lets a debounced flush racing a capture write
    // this tab's in-memory nulls back over the values the background just
    // stamped — a silent clobber. Adopt them from storage like the rest.
    entry.scroll = sp.scroll ?? null
    entry.document_size = sp.document_size ?? null
    // v1.6 context fields are background-owned like the fields above.
    entry.build = sp.build ?? null
    entry.environment = sp.environment ?? null
    entry.console_log = sp.console_log ?? null
    if (sp.collector_error === undefined) delete entry.collector_error
    else entry.collector_error = sp.collector_error
    const storedEls = new Map(sp.elements.map((e) => [e.id, e]))
    for (const el of entry.elements) {
      const se = storedEls.get(el.id)
      if (se && se.stale !== undefined) el.stale = se.stale
      else delete el.stale
    }
  }

  /**
   * SPA route change (v1.4 URL-keyed): flush the page we're leaving, then bind to
   * the entry for the new URL. If the (freshly-merged) session already has an
   * entry for that URL → REBIND to it so its annotations restore (returning to a
   * page shows its feedback again). Otherwise append a fresh entry. Any URL change
   * — push OR replace — routes through here; there is no replaceState special case.
   */
  async onUrlChange(url: string, title: string): Promise<void> {
    await this.flush()
    // After flush, this.session.pages is the freshly-merged storage snapshot, so
    // a URL another tab created is visible here and gets adopted (with its stored
    // annotations) rather than duplicated.
    this.page = findLastByUrl(this.session.pages, url) ?? createPageEntry(this.session, url, title)
    this.owned.add(this.page.page_id)
    await this.flush()
  }

  private markDirty(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, FLUSH_DEBOUNCE_MS)
  }
}
