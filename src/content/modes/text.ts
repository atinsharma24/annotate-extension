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
  annotationLayer: HTMLElement
}

interface PendingNote {
  attachedTo: string | null
  anchor: Point | null // document coords; null for element-attached notes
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
    this.openEditor(vx, vy)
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

  private openEditor(vx: number, vy: number): void {
    const editor = document.createElement('div')
    editor.className = 'annotate-note-editor'
    editor.style.position = 'fixed'
    editor.style.left = `${vx}px`
    editor.style.top = `${vy}px`

    const textarea = document.createElement('textarea')
    textarea.className = 'annotate-note-input'
    textarea.rows = 3
    textarea.placeholder = 'Add a note… (Enter to save, Esc to cancel)'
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
    editor.append(textarea, actions)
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

    box.append(badge, body)
    this.deps.annotationLayer.appendChild(box)
  }
}
