// src/content/modes/text.ts
import type { BBox, Note } from '../../shared/types'
import { viewportToDoc, type Point } from '../../shared/coords'
import { placeBeside } from '../lib/placement'
import { PRIORITY_COLORS } from '../../shared/theme'
import { icon } from '../icons'

// Re-exported for consumers that import the priority palette from the text mode.
export { PRIORITY_COLORS }

export interface TextDeps {
  getNotes: () => Note[]
  addNote: (n: Note) => void
  nextId: () => string
  /** Returns the pinned element id under the viewport point, or null. */
  findPinnedAt: (vx: number, vy: number) => string | null
  /**
   * Optional: resolve the document-space bbox for a pinned element id, used to
   * position element-attached notes beside their element. When absent or it
   * returns null, attached notes fall back to the layer's default flow.
   */
  getElementBbox?: (elementId: string) => BBox | null
  /**
   * Optional: delete a persisted note by id (mirrors the select mode's
   * removePinned). Wired by the content assembly so the per-note × button both
   * drops the note from the store and updates the status counter. Absent in
   * headless/unit contexts — the × still removes the DOM box.
   */
  removeNote?: (id: string) => void
  annotationLayer: HTMLElement
}

// Editor footprint used for viewport clamping (keep in sync with OVERLAY_CSS
// .annotate-note-editor width/height budget).
const EDITOR_W = 280
const EDITOR_H = 140
// Nominal footprint used by placeBeside for the attached-note editor. Height is
// the fuller budget (chips + hint + actions can wrap) so a right-edge element
// flips the editor to a side that genuinely fits.
const EDITOR_BOX_H = 160

// Nominal footprint for an element-attached note box when its real rendered
// size can't be measured (headless / offset* == 0). Width matches the note
// box's max-width; height is a representative single-/double-line footprint.
const NOTE_NOMINAL_W = 240
const NOTE_NOMINAL_H = 80
// Gutter kept between a clamped floating note's right edge and the page edge.
const FLOATING_GAP = 8

interface PendingNote {
  attachedTo: string | null
  anchor: Point | null // document coords; null for element-attached notes
  placeholder?: string // editor placeholder override (pin→note cadence)
}

/**
 * Text mode: click → small editor (textarea + Save/Cancel) → sticky-note box.
 * Clicking a pinned element attaches the note to it; clicking anywhere else
 * creates a floating note anchored at document coordinates.
 */
export class TextController {
  private deps: TextDeps
  private pending: PendingNote | null = null
  private editorEl: HTMLElement | null = null
  // Priority selected in the currently-open editor (null = none). Reset each
  // time an editor opens/closes.
  private pendingPriority: 1 | 2 | 3 | null = null
  // Re-paints the editor's priority chips to match pendingPriority. Set while an
  // editor is open (so the keyboard shortcut can refresh it); null otherwise.
  private updatePriorityChips: (() => void) | null = null
  // Caret/selection stashed by hideEditor() when the textarea held focus, so
  // showEditor() can put it back (see hideEditor's note on the focus-fixup rule).
  // Null whenever the editor is visible or was hidden without focus.
  private editorFocus: { start: number; end: number } | null = null

  constructor(deps: TextDeps) {
    this.deps = deps
  }

  /** Start a note at viewport coords. Cancels any previous pending note. */
  beginNote(vx: number, vy: number): void {
    if (this.pending) this.cancelNote()
    const attachedTo = this.deps.findPinnedAt(vx, vy)
    const anchor = attachedTo
      ? null
      : viewportToDoc({ x: vx, y: vy }, { x: window.scrollX ?? 0, y: window.scrollY ?? 0 })
    this.pending = { attachedTo, anchor }
    this.openEditor()
  }

  /**
   * Pin→note cadence: open a note editor pre-attached to a just-created pin.
   * Unlike beginNote (which hit-tests a click point), this attaches directly to
   * the given element id and places the editor beside its bbox via
   * getElementBbox. Same commit/cancel semantics — Esc or an empty commit skips,
   * leaving the pin in place.
   */
  beginNoteFor(elementId: string): void {
    if (this.pending) this.cancelNote()
    this.pending = {
      attachedTo: elementId,
      anchor: null,
      placeholder: 'Describe the issue… (Esc to skip)',
    }
    this.openEditor()
  }

  /** Save the pending note. Empty/whitespace-only text cancels instead. */
  commitNote(text: string): void {
    const pending = this.pending
    if (!pending) return
    const trimmed = text.trim()
    if (!trimmed) {
      this.cancelNote()
      return
    }
    const note: Note = pending.attachedTo
      ? { id: this.deps.nextId(), attached_to: pending.attachedTo, text: trimmed }
      : {
          id: this.deps.nextId(),
          attached_to: null,
          anchor: { x: pending.anchor!.x, y: pending.anchor!.y },
          text: trimmed,
        }
    // Attach the selected priority only when set, so the key is absent (not
    // undefined) on unprioritized notes and JSON omits it on export.
    if (this.pendingPriority) note.priority = this.pendingPriority
    this.deps.addNote(note)
    this.closeEditor()
    this.pending = null
    this.renderNote(note)
  }

  /** Dismiss the pending note without saving. */
  cancelNote(): void {
    this.closeEditor()
    this.pending = null
  }

  /**
   * Dismiss the pending note only if it belongs to `elementId`.
   *
   * Used when that element is undone: the pin→note cadence opens an editor for
   * every fresh pin, so undoing the pin without this would leave the editor
   * open and orphaned — committing it would create a note whose `attached_to`
   * points at an element that no longer exists (the same orphan the undo
   * cascade already prevents for *committed* notes). Leaves an editor belonging
   * to any other element alone.
   */
  cancelNoteFor(elementId: string): void {
    if (this.pending?.attachedTo === elementId) this.cancelNote()
  }

  /** True while a note editor is open (its textarea owns keyboard input). */
  get isEditing(): boolean {
    return this.editorEl !== null
  }

  /**
   * Set the priority for the currently-open editor (null clears it), repainting
   * the chips. No-op when no editor is open. Used by the E2E test bridge to drive
   * a prioritized note without synthesizing keystrokes.
   */
  setPendingPriority(priority: 1 | 2 | 3 | null): void {
    if (!this.editorEl) return
    this.pendingPriority = priority
    this.updatePriorityChips?.()
  }

  /** Re-render every persisted note (used on rehydration). */
  renderAll(): void {
    for (const el of Array.from(
      this.deps.annotationLayer.querySelectorAll('[data-note-id]'),
    )) {
      el.remove()
    }
    for (const note of this.deps.getNotes()) this.renderNote(note)
  }

  // --- editor UI -----------------------------------------------------------

  private openEditor(): void {
    const pending = this.pending
    if (!pending) return

    // Fresh editor → no priority selected yet.
    this.pendingPriority = null

    const editor = document.createElement('div')
    editor.className = 'annotate-note-editor'
    // Position in DOCUMENT space (position: absolute inside the annotation
    // layer, same coordinate space as the notes it creates) so the editor
    // stays glued to content on scroll instead of drifting like the old
    // position: fixed viewport placement did. Coords are then clamped so a
    // click near the right/bottom edge doesn't open the editor off-screen.
    const { x, y } = this.editorDocPosition(pending)
    editor.style.position = 'absolute'
    editor.style.left = `${x}px`
    editor.style.top = `${y}px`

    const textarea = document.createElement('textarea')
    textarea.className = 'annotate-note-input'
    textarea.rows = 3
    textarea.placeholder = pending.placeholder ?? 'Add a note…'
    textarea.addEventListener('keydown', (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === '1' || e.key === '2' || e.key === '3')) {
        // Cmd/Ctrl+1/2/3 sets priority; plain 1/2/3 still types into the note.
        e.preventDefault()
        this.pendingPriority = Number(e.key) as 1 | 2 | 3
        this.updatePriorityChips?.()
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        this.commitNote(textarea.value)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        this.cancelNote()
      }
      // Shift+Enter falls through → newline
    })

    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'annotate-note-save'
    saveBtn.textContent = 'Save'
    saveBtn.addEventListener('click', () => this.commitNote(textarea.value))

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'annotate-note-cancel'
    cancelBtn.textContent = 'Cancel'
    cancelBtn.addEventListener('click', () => this.cancelNote())

    const actions = document.createElement('div')
    actions.className = 'annotate-note-actions'
    actions.append(saveBtn, cancelBtn)

    const hint = document.createElement('div')
    hint.className = 'annotate-note-hint'
    hint.textContent = 'Enter to save · Esc to cancel'

    const priorityRow = this.buildPriorityRow()

    editor.append(textarea, priorityRow, hint, actions)
    this.deps.annotationLayer.appendChild(editor)

    this.editorEl = editor
    try {
      textarea.focus()
    } catch {
      /* headless environments may not support focus */
    }
  }

  private closeEditor(): void {
    this.editorEl?.remove()
    this.editorEl = null
    this.pendingPriority = null
    this.updatePriorityChips = null
  }

  /**
   * Compact priority row: three toggle chips (P1/P2/P3). Clicking a chip selects
   * it; clicking the active chip clears it. Styling is inline because styles.ts
   * is owned by another agent. Installs updatePriorityChips so the keyboard
   * shortcut and clicks share one repaint.
   */
  private buildPriorityRow(): HTMLElement {
    const row = document.createElement('div')
    row.className = 'annotate-note-priority'
    row.style.cssText = 'display:flex;gap:4px;'

    const chips = {} as Record<1 | 2 | 3, HTMLButtonElement>
    const update = (): void => {
      ;([1, 2, 3] as const).forEach((lvl) => {
        const chip = chips[lvl]
        // Theme-aware priority token (flips light↔dark) so inactive chip text
        // keeps AA contrast on the dark editor surface; --an-on-accent for active.
        const token = `var(--an-p${lvl})`
        const active = this.pendingPriority === lvl
        chip.style.background = active ? token : 'transparent'
        chip.style.color = active ? 'var(--an-on-accent)' : token
        chip.style.borderColor = token
        chip.setAttribute('aria-pressed', active ? 'true' : 'false')
      })
    }

    ;([1, 2, 3] as const).forEach((lvl) => {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'annotate-note-priority-chip'
      chip.dataset['priority'] = String(lvl)
      chip.textContent = `P${lvl}`
      chip.style.cssText =
        'appearance:none;cursor:pointer;font:inherit;font-size:11px;font-weight:700;' +
        'line-height:1;padding:3px 8px;border-radius:9px;border:1px solid;'
      chip.addEventListener('click', () => {
        // Toggle: clicking the active chip clears the selection.
        this.pendingPriority = this.pendingPriority === lvl ? null : lvl
        update()
      })
      chips[lvl] = chip
      row.appendChild(chip)
    })

    this.updatePriorityChips = update
    update()
    return row
  }

  /**
   * Hide the open editor WITHOUT discarding it — used during capture
   * (HIDE_CHROME) so a half-typed note doesn't burn into a snapshot. The editor
   * lives in the annotation layer (not the chrome layer), so it isn't hidden by
   * overlay.hideChrome(); we hide it explicitly here and restore it on
   * showEditor(). No-op when no editor is open. The textarea value is preserved.
   *
   * Uses `visibility`, not `display`, for ONE reason: display:none would cancel
   * and restart the editor's one-shot CSS entrance animation (annotate-pop), so
   * every hide/show read as the editor popping in afresh.
   *
   * It does NOT preserve focus on its own. An earlier revision claimed it did —
   * that was wrong: per the HTML focus-fixup rule an element that stops being
   * rendered stops being a focusable area, and Chrome applies that to
   * visibility:hidden just as it does to display:none. Losing the caret is not
   * merely cosmetic — once focus falls back to the body, index.ts's
   * `typingInField()` returns false and its window-level keydown handler starts
   * intercepting, so a subsequent Escape would DISCARD the note instead of being
   * handled by the textarea. Hence the explicit save/restore below.
   *
   * Note that since the auto-capture now defers while an editor is open
   * (lib/capture-defer.ts), this path only runs for publish-finalize, the
   * panel's manual re-snapshot, and the 30s deferral safety valve.
   */
  hideEditor(): void {
    const el = this.editorEl
    if (!el) return
    const ta = el.querySelector('textarea')
    // getRootNode() resolves to the closed shadow root the overlay lives in, so
    // this sees the real focus owner (document.activeElement would only ever
    // report the shadow host).
    const root = el.getRootNode() as unknown as DocumentOrShadowRoot
    this.editorFocus =
      ta && root.activeElement === ta
        ? { start: ta.selectionStart ?? 0, end: ta.selectionEnd ?? 0 }
        : null
    el.style.visibility = 'hidden'
  }

  /**
   * Restore an editor hidden by hideEditor() (used on SHOW_CHROME), re-focusing
   * the textarea and restoring the caret/selection when it held focus at hide
   * time. Restores nothing if the user had focus elsewhere — stealing it back
   * would be worse than the blur.
   */
  showEditor(): void {
    const el = this.editorEl
    if (!el) return
    el.style.visibility = ''
    const saved = this.editorFocus
    this.editorFocus = null
    if (!saved) return
    const ta = el.querySelector('textarea')
    if (!ta) return
    try {
      ta.focus({ preventScroll: true })
      ta.setSelectionRange(saved.start, saved.end)
    } catch {
      // focus options / setSelectionRange unsupported in headless engines.
    }
  }

  /**
   * Page bounds in DOCUMENT coordinates, used for position-aware placement.
   * Width is the layout (client) width so notes never force horizontal scroll;
   * height is the full scroll height so "below" almost always fits on tall
   * pages. Falls back to the viewport when a headless environment reports 0.
   */
  private pageDims(): { width: number; height: number } {
    const de = document.documentElement
    const width = de?.clientWidth || window.innerWidth || 0
    const height = de?.scrollHeight || window.innerHeight || 0
    return { width, height }
  }

  /**
   * Document-space top-left for the editor. Element-attached editors use
   * position-aware placement (placeBeside): they flip to the LEFT/BELOW/ABOVE
   * of the element when the RIGHT side would run off the page, matching
   * renderNote. Floating editors anchor at the click point (already document
   * coords), clamped to the current viewport so they can't open off-screen.
   */
  private editorDocPosition(pending: PendingNote): Point {
    if (pending.attachedTo && this.deps.getElementBbox) {
      const bbox = this.deps.getElementBbox(pending.attachedTo)
      if (bbox) {
        return placeBeside(bbox, { w: EDITOR_W, h: EDITOR_BOX_H }, this.pageDims())
      }
    }

    const sx = window.scrollX ?? 0
    const sy = window.scrollY ?? 0
    const vw = window.innerWidth ?? 0
    const vh = window.innerHeight ?? 0

    let docX = sx
    let docY = sy
    if (pending.anchor) {
      docX = pending.anchor.x
      docY = pending.anchor.y
    }

    // Clamp within the viewport at open time; never left/above the scroll origin.
    const x = Math.max(sx, Math.min(docX, sx + vw - EDITOR_W))
    const y = Math.max(sy, Math.min(docY, sy + vh - EDITOR_H))
    return { x, y }
  }

  // --- rendering -----------------------------------------------------------

  private renderNote(note: Note): void {
    const box = document.createElement('div')
    box.className = 'annotate-note'
    box.setAttribute('data-note-id', note.id)
    if (note.attached_to) box.setAttribute('data-attached-to', note.attached_to)
    box.style.position = 'absolute'

    const badge = document.createElement('span')
    badge.className = 'annotate-note-badge'
    badge.textContent = note.id

    // Prioritized notes: tint the box border and show a colored P-chip beside
    // the N-badge. Inline-styled (styles.ts is owned by another agent).
    let priorityChip: HTMLElement | null = null
    if (note.priority) {
      // Left-border keeps the priority hex; the badge uses the theme-aware token
      // so its fill/label track light↔dark (var(--an-p*) / var(--an-on-accent)).
      box.style.borderColor = PRIORITY_COLORS[note.priority]
      priorityChip = document.createElement('span')
      priorityChip.className = 'annotate-note-priority-badge'
      priorityChip.dataset['priority'] = String(note.priority)
      priorityChip.textContent = `P${note.priority}`
      priorityChip.style.cssText =
        `flex:none;padding:0 5px;height:18px;line-height:18px;border-radius:9px;` +
        `font-weight:700;font-size:11px;color:var(--an-on-accent);background:var(--an-p${note.priority});`
    }

    const body = document.createElement('span')
    body.className = 'annotate-note-text'
    body.textContent = note.text

    // Delete affordance: small × (visible on hover, styled in OVERLAY_CSS).
    // It carries pointer-events: auto so it's the one interactive part of an
    // otherwise click-through note box — clicking it drops the note from the
    // store (if wired) and removes the DOM box. stopPropagation keeps the click
    // from reaching the text surface underneath (which would begin a new note).
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'annotate-note-delete'
    del.setAttribute('aria-label', 'Delete note')
    del.innerHTML = icon('x', { size: 13 })
    del.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.removeNote?.(note.id)
      box.remove()
    })

    if (priorityChip) box.append(badge, priorityChip, body, del)
    else box.append(badge, body, del)
    this.deps.annotationLayer.appendChild(box)

    // Position AFTER append so the box's real rendered size is measurable
    // (offsetWidth/Height). Placement uses that size when available and falls
    // back to the nominal footprint in headless contexts where offset* is 0.
    this.positionNote(box, note)
  }

  /**
   * Place an already-appended note box in document space.
   *  - Floating notes anchor at their stored click point, but the RENDER x is
   *    clamped so a note near the right edge can't clip off-screen. The stored
   *    anchor stays the raw point (export coordinates are unchanged).
   *  - Element-attached notes use position-aware placement (placeBeside): they
   *    flip to the LEFT/BELOW/ABOVE of the element when the RIGHT side lacks room.
   *  - Without a resolvable bbox (no dep, or element gone) an attached note keeps
   *    the layer's default flow; the data-attached-to attribute remains the hook.
   */
  private positionNote(box: HTMLElement, note: Note): void {
    const noteW = box.offsetWidth || NOTE_NOMINAL_W
    const noteH = box.offsetHeight || NOTE_NOMINAL_H

    if (note.anchor) {
      const { width } = this.pageDims()
      const maxX = width - noteW - FLOATING_GAP
      const x = maxX >= 0 ? Math.max(0, Math.min(note.anchor.x, maxX)) : note.anchor.x
      box.style.left = `${x}px`
      box.style.top = `${note.anchor.y}px`
      return
    }

    if (note.attached_to && this.deps.getElementBbox) {
      const bbox = this.deps.getElementBbox(note.attached_to)
      if (bbox) {
        const { x, y } = placeBeside(bbox, { w: noteW, h: noteH }, this.pageDims())
        box.style.left = `${x}px`
        box.style.top = `${y}px`
      }
    }
  }
}
