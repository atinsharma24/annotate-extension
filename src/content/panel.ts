// Session review panel for the Annotate overlay. Self-contained: injects its own
// scoped <style> (every class prefixed .annotate-panel) so it can't collide with
// styles.ts. The caller appends `el` into the shadow root's chrome layer.
//
// Dark theme matches the toolbar visual language read from styles.ts:
//   surface  rgba(24,24,28,0.96)   accent #4463f0   text #e8e8ec
// Chip accents: elements red, notes yellow, drawings neutral.
import type { Session, PageEntry } from '../shared/types'

export type JumpKind = 'element' | 'note' | 'drawing'

export interface PanelDeps {
  getSession(): Session
  getCurrentPageId(): string
  onDeleteElement(pageId: string, id: string): void
  onDeleteDrawing(pageId: string, id: string): void
  onDeleteNote(pageId: string, id: string): void
  /**
   * Save a note edit. The panel ALWAYS passes the editor's current priority
   * state as the 4th arg: 1|2|3 to set, or null to clear.
   */
  onEditNote(pageId: string, id: string, text: string, priority: 1 | 2 | 3 | null): void
  onJumpTo(kind: JumpKind, pageId: string, id: string): void
  /**
   * Optional: re-capture the CURRENT page's screenshot. When present, the
   * current page section shows a "📸 Re-snapshot this page" action wired to the
   * silent capture path. Absent in headless/unit contexts.
   */
  onResnapshot?(pageId: string): void
}

export interface Panel {
  el: HTMLElement
  open(): void
  close(): void
  toggle(): void
  refresh(): void
  readonly isOpen: boolean
}

// Priority palette (P1 highest): red / orange / slate gray. Matches text.ts.
const PRIORITY_COLORS: Record<1 | 2 | 3, string> = {
  1: '#e5484d',
  2: '#f5a524',
  3: '#8b8d98',
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, Math.max(0, max - 1)) + '…'
}

function urlPath(url: string): { host: string; path: string } {
  // Avoid URL constructor assumptions; parse leniently for headless safety.
  const m = /^[a-zA-Z][\w+.-]*:\/\/([^/?#]*)([^#]*)/.exec(url)
  if (m) return { host: m[1] || '', path: m[2] || '/' }
  return { host: '', path: url }
}

export function createPanel(deps: PanelDeps): Panel {
  const el = document.createElement('aside')
  el.className = 'annotate-panel'

  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  el.appendChild(style)

  const body = document.createElement('div')
  body.className = 'annotate-panel-scroll'
  el.appendChild(body)

  let open = false

  function setOpen(v: boolean): void {
    open = v
    el.classList.toggle('is-open', v)
  }

  function makeChip(
    kind: JumpKind,
    label: string,
    text: string,
    accent: string,
    pageId: string,
    id: string,
    isCurrent: boolean,
  ): HTMLElement {
    const row = document.createElement('div')
    row.className = 'annotate-panel-row'
    row.dataset['kind'] = kind
    row.dataset['id'] = id
    if (!isCurrent) row.classList.add('is-dim')

    const badge = document.createElement('span')
    badge.className = 'annotate-panel-badge'
    badge.dataset['accent'] = accent
    badge.textContent = label
    row.appendChild(badge)

    const txt = document.createElement('span')
    txt.className = 'annotate-panel-rowtext'
    txt.textContent = text
    row.appendChild(txt)

    if (isCurrent) {
      row.addEventListener('click', (e) => {
        // Ignore clicks that originate on the action buttons / editor.
        const t = e.target as HTMLElement
        if (t.closest('.annotate-panel-del, .annotate-panel-edit, .annotate-panel-editor')) return
        deps.onJumpTo(kind, pageId, id)
      })
    }
    return row
  }

  function addDelete(row: HTMLElement, onDel: () => void): void {
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'annotate-panel-del'
    del.title = 'Delete'
    del.setAttribute('aria-label', 'Delete')
    del.textContent = '×'
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      onDel()
      refresh()
    })
    row.appendChild(del)
  }

  function makePriorityChip(priority: 1 | 2 | 3): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'annotate-panel-priority'
    chip.dataset['priority'] = String(priority)
    chip.textContent = `P${priority}`
    chip.style.cssText =
      `flex:none;min-width:20px;height:18px;padding:0 5px;border-radius:9px;` +
      `font-weight:700;font-size:10px;line-height:18px;text-align:center;` +
      `color:#ffffff;background:${PRIORITY_COLORS[priority]};`
    return chip
  }

  function makeNoteRow(
    page: PageEntry,
    note: { id: string; text: string; priority?: 1 | 2 | 3 },
    isCurrent: boolean,
  ): HTMLElement {
    const row = makeChip('note', note.id, truncate(note.text, 60), 'note', page.page_id, note.id, isCurrent)

    // Prioritized notes show a colored P-chip right after the N-badge.
    if (note.priority) {
      const txt = row.querySelector('.annotate-panel-rowtext')
      row.insertBefore(makePriorityChip(note.priority), txt)
    }

    const edit = document.createElement('button')
    edit.type = 'button'
    edit.className = 'annotate-panel-edit'
    edit.title = 'Edit note'
    edit.setAttribute('aria-label', 'Edit note')
    edit.textContent = '✎'
    edit.addEventListener('click', (e) => {
      e.stopPropagation()
      startEdit(row, page.page_id, note)
    })
    row.appendChild(edit)

    addDelete(row, () => deps.onDeleteNote(page.page_id, note.id))
    return row
  }

  function startEdit(
    row: HTMLElement,
    pageId: string,
    note: { id: string; text: string; priority?: 1 | 2 | 3 },
  ): void {
    if (row.querySelector('.annotate-panel-editor')) return
    const editor = document.createElement('div')
    editor.className = 'annotate-panel-editor'

    const ta = document.createElement('textarea')
    ta.className = 'annotate-panel-textarea'
    ta.value = note.text
    editor.appendChild(ta)

    // Priority toggle row: three chips (P1/P2/P3). Clicking the active chip
    // clears it. Seeded from the note's current priority.
    let editPriority: 1 | 2 | 3 | null = note.priority ?? null
    const priRow = document.createElement('div')
    priRow.className = 'annotate-panel-priorityrow'
    priRow.style.cssText = 'display:flex;gap:4px;'
    const priChips = {} as Record<1 | 2 | 3, HTMLButtonElement>
    const updatePri = (): void => {
      ;([1, 2, 3] as const).forEach((lvl) => {
        const chip = priChips[lvl]
        const color = PRIORITY_COLORS[lvl]
        const active = editPriority === lvl
        chip.style.background = active ? color : 'transparent'
        chip.style.color = active ? '#ffffff' : color
        chip.style.borderColor = color
        chip.setAttribute('aria-pressed', active ? 'true' : 'false')
      })
    }
    ;([1, 2, 3] as const).forEach((lvl) => {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'annotate-panel-prichip'
      chip.dataset['priority'] = String(lvl)
      chip.textContent = `P${lvl}`
      chip.style.cssText =
        'appearance:none;cursor:pointer;font:inherit;font-size:10px;font-weight:700;' +
        'line-height:1;padding:3px 7px;border-radius:9px;border:1px solid;'
      chip.addEventListener('click', (e) => {
        e.stopPropagation()
        editPriority = editPriority === lvl ? null : lvl
        updatePri()
      })
      priChips[lvl] = chip
      priRow.appendChild(chip)
    })
    updatePri()
    editor.appendChild(priRow)

    const actions = document.createElement('div')
    actions.className = 'annotate-panel-editactions'

    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'annotate-panel-save'
    save.textContent = 'Save'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'annotate-panel-cancel'
    cancel.textContent = 'Cancel'
    actions.appendChild(cancel)
    actions.appendChild(save)
    editor.appendChild(actions)

    function commit(): void {
      deps.onEditNote(pageId, note.id, ta.value, editPriority)
      refresh()
    }
    function abort(): void {
      editor.remove()
    }
    save.addEventListener('click', (e) => {
      e.stopPropagation()
      commit()
    })
    cancel.addEventListener('click', (e) => {
      e.stopPropagation()
      abort()
    })
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        commit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        abort()
      }
    })

    row.appendChild(editor)
    ta.focus()
  }

  function renderPage(page: PageEntry, isCurrent: boolean): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'annotate-panel-page'
    sec.dataset['pageId'] = page.page_id
    if (isCurrent) sec.classList.add('is-current')

    const head = document.createElement('div')
    head.className = 'annotate-panel-pagehead'

    const title = document.createElement('div')
    title.className = 'annotate-panel-title'
    title.textContent = truncate(page.title || '(untitled)', 40)
    head.appendChild(title)

    const { host, path } = urlPath(page.url)
    const loc = document.createElement('div')
    loc.className = 'annotate-panel-url'
    loc.textContent = truncate(host + path, 44)
    head.appendChild(loc)

    const badge = document.createElement('div')
    if (page.captured_at) {
      badge.className = 'annotate-panel-captured'
      badge.textContent = '✓ captured'
    } else {
      badge.className = 'annotate-panel-uncaptured'
      badge.textContent = '○ not snapshotted'
    }
    head.appendChild(badge)

    // Re-snapshot action — current page only, and only when the caller wired it.
    if (isCurrent && deps.onResnapshot) {
      const resnap = document.createElement('button')
      resnap.type = 'button'
      resnap.className = 'annotate-panel-resnap'
      resnap.textContent = '📸 Re-snapshot this page'
      resnap.addEventListener('click', (e) => {
        e.stopPropagation()
        deps.onResnapshot!(page.page_id)
      })
      head.appendChild(resnap)
    }

    sec.appendChild(head)

    const list = document.createElement('div')
    list.className = 'annotate-panel-list'

    for (const e of page.elements) {
      const row = makeChip('element', e.id, truncate(e.selector, 32), 'element', page.page_id, e.id, isCurrent)
      addDelete(row, () => deps.onDeleteElement(page.page_id, e.id))
      list.appendChild(row)
    }
    for (const n of page.notes) {
      list.appendChild(makeNoteRow(page, n, isCurrent))
    }
    for (const d of page.drawings) {
      const row = makeChip('drawing', d.id, d.type, 'drawing', page.page_id, d.id, isCurrent)
      addDelete(row, () => deps.onDeleteDrawing(page.page_id, d.id))
      list.appendChild(row)
    }

    if (!page.elements.length && !page.notes.length && !page.drawings.length) {
      const none = document.createElement('div')
      none.className = 'annotate-panel-none'
      none.textContent = 'No annotations on this page'
      list.appendChild(none)
    }

    sec.appendChild(list)
    return sec
  }

  function refresh(): void {
    body.replaceChildren()
    const session = deps.getSession()
    const currentId = deps.getCurrentPageId()

    const header = document.createElement('div')
    header.className = 'annotate-panel-header'
    const htitle = document.createElement('span')
    htitle.className = 'annotate-panel-headtitle'
    htitle.textContent = `Session — ${session.pages.length} page${session.pages.length === 1 ? '' : 's'}`
    header.appendChild(htitle)

    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'annotate-panel-close'
    close.title = 'Close'
    close.setAttribute('aria-label', 'Close')
    close.textContent = '×'
    close.addEventListener('click', () => setOpen(false))
    header.appendChild(close)
    body.appendChild(header)

    const hasAny = session.pages.some(
      (p) => p.elements.length || p.notes.length || p.drawings.length,
    )
    if (!session.pages.length || !hasAny) {
      const empty = document.createElement('div')
      empty.className = 'annotate-panel-empty'
      empty.textContent = 'No annotations yet'
      body.appendChild(empty)
      return
    }

    for (const page of session.pages) {
      body.appendChild(renderPage(page, page.page_id === currentId))
    }
  }

  return {
    el,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    refresh,
    get isOpen() {
      return open
    },
  }
}

const PANEL_CSS = `
.annotate-panel {
  position: fixed;
  top: 0;
  right: 0;
  width: 320px;
  height: 100%;
  z-index: 2147483646;
  transform: translateX(100%);
  transition: transform 200ms ease;
  background: rgba(24, 24, 28, 0.96);
  box-shadow: -6px 0 24px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.08);
  color: #e8e8ec;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  display: flex;
  flex-direction: column;
}
.annotate-panel.is-open {
  transform: translateX(0);
}
.annotate-panel * {
  box-sizing: border-box;
}
.annotate-panel-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
  overflow-x: hidden;
}
.annotate-panel-header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 14px 12px;
  background: rgba(24, 24, 28, 0.98);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}
.annotate-panel-headtitle {
  font-weight: 700;
  font-size: 14px;
}
.annotate-panel-close {
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: transparent;
  color: #cfcfd6;
  font: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.annotate-panel-close:hover {
  background: rgba(255, 255, 255, 0.12);
}
.annotate-panel-empty {
  padding: 40px 16px;
  text-align: center;
  color: #8a8a93;
}
.annotate-panel-page {
  padding: 12px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.annotate-panel-page.is-current {
  box-shadow: inset 3px 0 0 #4463f0;
  background: rgba(68, 99, 240, 0.06);
}
.annotate-panel-pagehead {
  margin-bottom: 8px;
}
.annotate-panel-title {
  font-weight: 600;
  color: #f2f2f5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.annotate-panel-url {
  font-size: 11px;
  color: #8a8a93;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.annotate-panel-captured {
  margin-top: 4px;
  font-size: 11px;
  font-weight: 600;
  color: #4ec27a;
}
.annotate-panel-uncaptured {
  margin-top: 4px;
  font-size: 11px;
  color: #6b6b73;
}
.annotate-panel-resnap {
  appearance: none;
  margin-top: 8px;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #d5d5db;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.annotate-panel-resnap:hover {
  background: rgba(68, 99, 240, 0.22);
  color: #ffffff;
}
.annotate-panel-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.annotate-panel-none {
  font-size: 11px;
  color: #6b6b73;
  padding: 2px 0;
}
.annotate-panel-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 5px 26px 5px 6px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.annotate-panel-row:hover {
  background: rgba(255, 255, 255, 0.06);
}
.annotate-panel-row.is-dim {
  opacity: 0.55;
  cursor: default;
}
.annotate-panel-row.is-dim:hover {
  background: transparent;
}
.annotate-panel-badge {
  flex: none;
  min-width: 22px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  font-weight: 700;
  font-size: 10px;
  line-height: 18px;
  text-align: center;
  color: #ffffff;
}
.annotate-panel-badge[data-accent='element'] {
  background: #ff3333;
}
.annotate-panel-badge[data-accent='note'] {
  background: #ffaa00;
  color: #24242a;
}
.annotate-panel-badge[data-accent='drawing'] {
  background: rgba(255, 255, 255, 0.22);
}
.annotate-panel-rowtext {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: #d5d5db;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.annotate-panel-del {
  position: absolute;
  top: 4px;
  right: 4px;
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 18px;
  height: 18px;
  border-radius: 6px;
  background: transparent;
  color: #9a9aa3;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease;
}
.annotate-panel-row:hover .annotate-panel-del {
  opacity: 1;
}
.annotate-panel-del:hover {
  background: rgba(255, 51, 51, 0.2);
  color: #ff6b6b;
}
.annotate-panel-edit {
  flex: none;
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 18px;
  height: 18px;
  border-radius: 6px;
  background: transparent;
  color: #9a9aa3;
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease;
}
.annotate-panel-row:hover .annotate-panel-edit {
  opacity: 1;
}
.annotate-panel-edit:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #e8e8ec;
}
.annotate-panel-editor {
  flex: 1 0 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
}
.annotate-panel-textarea {
  appearance: none;
  width: 100%;
  min-height: 56px;
  margin: 0;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(0, 0, 0, 0.28);
  color: #f2f2f5;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.4;
  resize: vertical;
  outline: none;
}
.annotate-panel-textarea:focus {
  border-color: #4463f0;
}
.annotate-panel-editactions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.annotate-panel-editactions button {
  appearance: none;
  margin: 0;
  padding: 4px 10px;
  border-radius: 6px;
  border: none;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.annotate-panel-save {
  background: #4463f0;
  color: #ffffff;
}
.annotate-panel-save:hover {
  background: #3a56d6;
}
.annotate-panel-cancel {
  background: transparent;
  color: #cfcfd6;
}
.annotate-panel-cancel:hover {
  background: rgba(255, 255, 255, 0.12);
}
`
