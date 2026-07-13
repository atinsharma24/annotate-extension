// src/content/page-session.ts
// Live, in-memory view of the active session focused on the CURRENT page entry.
// Mode controllers mutate through it; mutations mark the session dirty and
// schedule a debounced flush to chrome.storage.local (design §2 "write cadence":
// ~500 ms debounce + flush on visibilitychange/pagehide, handled by the caller).
import type { Session, PageEntry, Note, Drawing, PinnedElement } from '../shared/types'
import { loadSession, saveSession, createPageEntry, nextId } from '../shared/session'

const FLUSH_DEBOUNCE_MS = 500

// Per-TAB visit binding. sessionStorage is tab-scoped, so this pins which page
// entry THIS tab is annotating even when another tab (or a revisit) is on the
// same URL. Value is JSON `{ url, page_id }`.
const VISIT_KEY = 'annotate_visit'

function getVisitStorage(): Storage | undefined {
  try {
    return globalThis.sessionStorage
  } catch {
    return undefined
  }
}

function readVisit(storage: Storage | undefined): { url: string; page_id: string } | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(VISIT_KEY)
    if (!raw) return null
    const v = JSON.parse(raw)
    if (v && typeof v.url === 'string' && typeof v.page_id === 'string') {
      return { url: v.url, page_id: v.page_id }
    }
  } catch {
    // Corrupt binding — fall through to a fresh entry.
  }
  return null
}

function writeVisit(storage: Storage | undefined, url: string, pageId: string): void {
  if (!storage) return
  try {
    storage.setItem(VISIT_KEY, JSON.stringify({ url, page_id: pageId }))
  } catch {
    // Best-effort; a lost binding just means the next init appends a fresh entry.
  }
}

export class PageSession {
  /** Live reference to the whole session (all pages). */
  readonly session: Session
  /** Live reference to the current page entry (a member of session.pages). */
  page: PageEntry

  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly visit: Storage | undefined
  /**
   * page_ids THIS tab created/bound (its OWNED entries). A page entry belongs to
   * exactly one tab — opaque ids + per-tab binding guarantee no two tabs share an
   * entry — so this tab is the sole authority for its owned pages' annotations.
   * flush writes back only owned pages; every other page comes from storage
   * (authoritative for the tab that owns it), which is what stops cross-tab bleed
   * while still letting a single tab edit any page in its own history.
   */
  private readonly owned = new Set<string>()

  private constructor(session: Session, page: PageEntry, visit: Storage | undefined) {
    this.session = session
    this.page = page
    this.visit = visit
    this.owned.add(page.page_id)
  }

  /**
   * Load the active session (throws if none — the background only injects the
   * content script when a session exists) and bind to a page entry for `url`.
   *
   * Per-tab binding: if this tab's stored visit binding matches `url` AND its
   * page_id still exists in the loaded session, rebind to that SAME entry — this
   * is the reload / re-injection case, where we must not fork a new entry.
   * Otherwise ALWAYS append a fresh entry (opaque unique id) and record the
   * binding, so two tabs on the same URL never share one entry.
   */
  static async init(url: string, title: string): Promise<PageSession> {
    const session = await loadSession()
    if (!session) throw new Error('[annotate] no active session to attach to')
    const visit = getVisitStorage()
    const binding = readVisit(visit)
    let page: PageEntry | undefined
    if (binding && binding.url === url) {
      page = session.pages.find((p) => p.page_id === binding.page_id)
    }
    if (!page) {
      page = createPageEntry(session, url, title)
      writeVisit(visit, url, page.page_id)
    }
    return new PageSession(session, page, visit)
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
   * update it in place rather than appending a new page entry. The visit
   * binding's url is refreshed too so a later reload rebinds to this entry.
   */
  updateCurrentUrl(url: string, title: string): void {
    this.page.url = url
    this.page.title = title
    writeVisit(this.visit, url, this.page.page_id)
    this.markDirty()
  }

  // --- persistence ----------------------------------------------------------

  /**
   * Persist now, cancelling any pending debounced flush. This is the single
   * merge point for multiple writers (other tabs + the background):
   *
   *  1. Load a FRESH snapshot from storage (authoritative for every OTHER tab's
   *     pages, and for background-owned capture fields). If it's gone (session
   *     discarded mid-flight) we do NOT resurrect it.
   *  2. Merge the background-owned capture fields (screenshot/captured_at/
   *     viewport, elements[].stale) from fresh's matching entry INTO our live
   *     entry — otherwise a post-capture flush would clobber the screenshot with
   *     the stale null we booted with.
   *  3. Build the result FROM fresh with exactly ONE substitution: our live
   *     `this.page` (authoritative for its own annotations) replaces its page_id
   *     match, or is appended if fresh doesn't have it yet. Every other tab's
   *     entry survives untouched.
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
    // Build the result FROM fresh (authoritative for every page THIS tab does not
    // own — i.e. other tabs' entries) and substitute in each page this tab owns.
    // Owned pages carry this tab's authoritative annotations; merge the
    // background-owned capture fields from fresh's matching entry before writing.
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
    const storedEls = new Map(sp.elements.map((e) => [e.id, e]))
    for (const el of entry.elements) {
      const se = storedEls.get(el.id)
      if (se && se.stale !== undefined) el.stale = se.stale
      else delete el.stale
    }
  }

  /**
   * SPA route change: flush the current page, then bind to a NEW page entry for
   * the new URL (always fresh — a route change is a new visit) and record it as
   * this tab's visit binding. Prior annotations stay bound to their entry.
   */
  async onUrlChange(url: string, title: string): Promise<void> {
    await this.flush()
    this.page = createPageEntry(this.session, url, title)
    this.owned.add(this.page.page_id)
    writeVisit(this.visit, url, this.page.page_id)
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
