// src/content/page-session.ts
// Live, in-memory view of the active session focused on the CURRENT page entry.
// Mode controllers mutate through it; mutations mark the session dirty and
// schedule a debounced flush to chrome.storage.local (design §2 "write cadence":
// ~500 ms debounce + flush on visibilitychange/pagehide, handled by the caller).
import type { Session, PageEntry, Note, Drawing, PinnedElement } from '../shared/types'
import { loadSession, saveSession, ensurePageEntry, nextId } from '../shared/session'

const FLUSH_DEBOUNCE_MS = 500

export class PageSession {
  /** Live reference to the whole session (all pages). */
  readonly session: Session
  /** Live reference to the current page entry (a member of session.pages). */
  page: PageEntry

  private dirty = false
  private timer: ReturnType<typeof setTimeout> | null = null

  private constructor(session: Session, page: PageEntry) {
    this.session = session
    this.page = page
  }

  /**
   * Load the active session (throws if none — the background only injects the
   * content script when a session exists), ensure a page entry for `url`, and
   * return a PageSession bound to it.
   */
  static async init(url: string, title: string): Promise<PageSession> {
    const session = await loadSession()
    if (!session) throw new Error('[annotate] no active session to attach to')
    const page = ensurePageEntry(session, url, title)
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

  /** Edit a note's text on ANY page in the session (data-only; safe off-page). */
  editNoteInPage(pageId: string, id: string, text: string): void {
    const page = this.session.pages.find((p) => p.page_id === pageId)
    if (!page) return
    const note = page.notes.find((n) => n.id === id)
    if (!note) return
    note.text = text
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

  /**
   * SPA replaceState: the current entry IS the new URL (same history slot), so
   * update it in place rather than appending a new page entry.
   */
  updateCurrentUrl(url: string, title: string): void {
    this.page.url = url
    this.page.title = title
    this.markDirty()
  }

  // --- persistence ----------------------------------------------------------

  /**
   * Persist the whole session now, cancelling any pending debounced flush.
   *
   * Read-merge-write: content owns annotations, the background owns capture
   * fields (screenshot/captured_at/viewport, elements[].stale). The in-memory
   * session is loaded once at init and never learns the background's writes, so
   * before saving we copy those fields back FROM storage into memory — otherwise
   * a post-capture flush would clobber the screenshot with the stale null we
   * booted with. flush is the single merge point of the two writers.
   *
   * Guards: if storage has no session (discarded mid-flight) we do NOT resurrect
   * it. And we skip the save entirely when nothing is dirty and nothing merged.
   */
  async flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const stored = await loadSession()
    if (!stored) {
      // Session was discarded while a flush was pending — do not recreate it.
      this.dirty = false
      return
    }
    const merged = this.mergeCaptureFields(stored)
    if (!this.dirty && !merged) return
    this.dirty = false
    await saveSession(this.session)
  }

  /**
   * Copy background-owned capture fields from `stored` into the in-memory
   * session (match pages by page_id, elements by id). Returns true if any
   * in-memory field actually changed.
   */
  private mergeCaptureFields(stored: Session): boolean {
    let changed = false
    const storedPages = new Map(stored.pages.map((p) => [p.page_id, p]))
    for (const page of this.session.pages) {
      const sp = storedPages.get(page.page_id)
      if (!sp) continue
      if (page.screenshot !== sp.screenshot) {
        page.screenshot = sp.screenshot
        changed = true
      }
      if (page.captured_at !== sp.captured_at) {
        page.captured_at = sp.captured_at
        changed = true
      }
      if (page.viewport !== sp.viewport) {
        page.viewport = sp.viewport
        changed = true
      }
      const storedEls = new Map(sp.elements.map((e) => [e.id, e]))
      for (const el of page.elements) {
        const se = storedEls.get(el.id)
        if (se && se.stale !== undefined) {
          if (el.stale !== se.stale) {
            el.stale = se.stale
            changed = true
          }
        } else if (el.stale !== undefined) {
          delete el.stale
          changed = true
        }
      }
    }
    return changed
  }

  /**
   * SPA route change: flush the current page, then bind to a (possibly new)
   * page entry for the new URL. Prior annotations stay bound to their entry.
   */
  async onUrlChange(url: string, title: string): Promise<void> {
    await this.flush()
    this.page = ensurePageEntry(this.session, url, title)
    await this.flush()
  }

  private markDirty(): void {
    this.dirty = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, FLUSH_DEBOUNCE_MS)
  }
}
