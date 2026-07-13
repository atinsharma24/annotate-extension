// src/content/modes/text.ts
import type { BBox, Note } from '../../shared/types'
import { viewportToDoc, type Point } from '../../shared/coords'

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
      if (e.key === 'Enter' && !e.shiftKey) {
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

    editor.append(textarea, hint, actions)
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
  }

  /**
   * Hide the open editor WITHOUT discarding it — used during capture
   * (HIDE_CHROME) so a half-typed note doesn't burn into a snapshot. The editor
   * lives in the annotation layer (not the chrome layer), so it isn't hidden by
   * overlay.hideChrome(); we hide it explicitly here and restore it on
   * showEditor(). No-op when no editor is open. The textarea value is preserved.
   */
  hideEditor(): void {
    if (this.editorEl) this.editorEl.style.display = 'none'
  }

  /** Restore an editor hidden by hideEditor() (used on SHOW_CHROME). */
  showEditor(): void {
    if (this.editorEl) this.editorEl.style.display = ''
  }

  /**
   * Document-space top-left for the editor, clamped to the current viewport so
   * it can't open off-screen. Floating notes anchor at the click point (already
   * document coords); element-attached notes open just past the element's bbox
   * right edge, matching renderNote's placement.
   */
  private editorDocPosition(pending: PendingNote): Point {
    const sx = window.scrollX ?? 0
    const sy = window.scrollY ?? 0
    const vw = window.innerWidth ?? 0
    const vh = window.innerHeight ?? 0

    let docX = sx
    let docY = sy
    if (pending.anchor) {
      docX = pending.anchor.x
      docY = pending.anchor.y
    } else if (pending.attachedTo && this.deps.getElementBbox) {
      const bbox = this.deps.getElementBbox(pending.attachedTo)
      if (bbox) {
        docX = bbox.x + bbox.w + 8
        docY = bbox.y
      }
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
    if (note.anchor) {
      // Floating note: absolute in document space inside the annotation layer.
      box.style.left = `${note.anchor.x}px`
      box.style.top = `${note.anchor.y}px`
    } else if (note.attached_to && this.deps.getElementBbox) {
      // Element-attached note: sit it just to the right of the element's
      // document-space bbox (same coordinate space the annotation layer uses).
      const bbox = this.deps.getElementBbox(note.attached_to)
      if (bbox) {
        box.style.left = `${bbox.x + bbox.w + 8}px`
        box.style.top = `${bbox.y}px`
      }
    }
    // Without a resolvable bbox (no dep, or element gone) the note keeps the
    // layer's default flow; the data-attached-to attribute remains the hook.

    const badge = document.createElement('span')
    badge.className = 'annotate-note-badge'
    badge.textContent = note.id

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
    del.textContent = '×'
    del.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.removeNote?.(note.id)
      box.remove()
    })

    box.append(badge, body, del)
    this.deps.annotationLayer.appendChild(box)
  }
}
