// src/content/lib/undo-stack.ts
// Pure, per-page "last annotation" undo stack for the content script. index.ts
// pushes a creation event ({kind, id}) whenever a NEW annotation is committed
// (a fresh pin, a committed note — including the auto-note cadence — or a
// finished drawing). Moves/edits are NOT tracked. 'annotate:undo' (toolbar) and
// Cmd/Ctrl+Z pop the most recent LIVE creation and hand it back to index.ts,
// which performs the actual removal + rerender.
//
// Kept pure (no DOM, no PageSession) so the push/pop/skip-dead/cascade-grouping
// rules are unit-testable headless. The stack resets on page (URL) change — undo
// is per-page.

export type UndoKind = 'element' | 'note' | 'drawing'

export interface UndoEntry {
  kind: UndoKind
  id: string
}

/** Result of a pop: the undone creation plus any notes cascaded off an element. */
export interface PoppedUndo {
  entry: UndoEntry
  /** Ids of notes attached to an undone element (removed alongside it). */
  cascadeNoteIds: string[]
}

export interface PopDeps {
  /** True when the annotation still exists (panel/× may have deleted it). */
  isLive: (kind: UndoKind, id: string) => boolean
  /** Ids of notes attached_to the given element id (cascade set). */
  attachedNoteIds: (elementId: string) => string[]
}

export class UndoStack {
  private stack: UndoEntry[] = []

  get size(): number {
    return this.stack.length
  }

  /** Record a freshly-created annotation. */
  push(entry: UndoEntry): void {
    this.stack.push(entry)
  }

  /** Drop the whole stack (page change → per-page undo). */
  clear(): void {
    this.stack = []
  }

  /**
   * Pop the most recent LIVE creation. Entries whose annotation was already
   * removed elsewhere (panel delete, note ×, badge unpin) are discarded until a
   * live one is found or the stack empties → returns null.
   *
   * Cascade grouping: undoing an element also removes every note attached_to it,
   * so those notes' OWN stack entries are pruned here (a later undo must not try
   * to re-remove a note that vanished with its element). The removed note ids are
   * returned so the caller can rerender + build the "Undid E3 + note" flash.
   */
  pop(deps: PopDeps): PoppedUndo | null {
    while (this.stack.length > 0) {
      const entry = this.stack.pop()!
      if (!deps.isLive(entry.kind, entry.id)) continue // skip dead
      if (entry.kind === 'element') {
        const cascadeNoteIds = deps.attachedNoteIds(entry.id)
        if (cascadeNoteIds.length > 0) {
          const set = new Set(cascadeNoteIds)
          this.stack = this.stack.filter((e) => !(e.kind === 'note' && set.has(e.id)))
        }
        return { entry, cascadeNoteIds }
      }
      return { entry, cascadeNoteIds: [] }
    }
    return null
  }
}

/** Flash label for a completed undo. Compound for element+note cascades. */
export function undoFlashLabel(popped: PoppedUndo): string {
  const { entry, cascadeNoteIds } = popped
  if (entry.kind === 'element' && cascadeNoteIds.length > 0) {
    const n = cascadeNoteIds.length
    return `Undid ${entry.id} + ${n === 1 ? 'note' : `${n} notes`} ✓`
  }
  return `Undid ${entry.id} ✓`
}
