// Session review panel for the Annotate overlay. Self-contained: injects its own
// scoped <style> (every class prefixed .annotate-panel) so it can't collide with
// styles.ts. The caller appends `el` into the shadow root's chrome layer.
//
// Fully token-driven (var(--an-*)) so it inherits the overlay's light/dark theme
// from the shadow host. Priority chips use the shared token palette.
import type { Session, PageEntry } from '../shared/types'
import { icon, iconEl } from './icons'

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
   * current page section shows a "Re-snapshot this page" action wired to the
   * silent capture path. Absent in headless/unit contexts.
   */
  onResnapshot?(pageId: string): void
  /** Optional: full-page (scroll-and-stitch) snapshot of the CURRENT page. */
  onFullSnapshot?(pageId: string): void
}

export interface Panel {
  el: HTMLElement
  open(): void
  close(): void
  toggle(): void
  refresh(): void
  readonly isOpen: boolean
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
    del.innerHTML = icon('x', { size: 14 })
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
      `color:var(--an-on-accent);background:var(--an-p${priority});`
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
    edit.innerHTML = icon('draw', { size: 14 })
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
        // Theme-aware priority token so inactive chip text keeps AA contrast in
        // dark; --an-on-accent for the active (filled) chip.
        const token = `var(--an-p${lvl})`
        const active = editPriority === lvl
        chip.style.background = active ? token : 'transparent'
        chip.style.color = active ? 'var(--an-on-accent)' : token
        chip.style.borderColor = token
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
      badge.append(iconEl('check', { size: 13 }), document.createTextNode('captured'))
    } else {
      badge.className = 'annotate-panel-uncaptured'
      badge.append(iconEl('circle-dashed', { size: 13 }), document.createTextNode('not snapshotted'))
    }
    head.appendChild(badge)

    // Re-snapshot action — current page only, and only when the caller wired it.
    if (isCurrent && deps.onResnapshot) {
      const resnap = document.createElement('button')
      resnap.type = 'button'
      resnap.className = 'annotate-panel-resnap'
      resnap.append(iconEl('camera', { size: 15 }), document.createTextNode('Re-snapshot this page'))
      resnap.addEventListener('click', (e) => {
        e.stopPropagation()
        deps.onResnapshot!(page.page_id)
      })
      head.appendChild(resnap)
    }

    // Full-page (scroll-and-stitch) snapshot — current page only.
    if (isCurrent && deps.onFullSnapshot) {
      const full = document.createElement('button')
      full.type = 'button'
      full.className = 'annotate-panel-resnap'
      full.append(iconEl('camera', { size: 15 }), document.createTextNode('Full-page snapshot'))
      full.addEventListener('click', (e) => {
        e.stopPropagation()
        deps.onFullSnapshot!(page.page_id)
      })
      head.appendChild(full)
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
    const headLeft = document.createElement('div')
    headLeft.className = 'annotate-panel-headleft'
    const brand = iconEl('panel', { size: 18 })
    brand.className = 'annotate-panel-headicon'
    const htitle = document.createElement('span')
    htitle.className = 'annotate-panel-headtitle'
    htitle.textContent = `Session — ${session.pages.length} page${session.pages.length === 1 ? '' : 's'}`
    headLeft.append(brand, htitle)
    header.appendChild(headLeft)

    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'annotate-panel-close'
    close.title = 'Close'
    close.setAttribute('aria-label', 'Close')
    close.innerHTML = icon('x', { size: 16 })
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
  width: 340px;
  height: 100%;
  z-index: 2147483646;
  transform: translateX(100%);
  transition: transform var(--an-dur-panel) var(--an-ease-out);
  background: var(--an-bg-surface);
  box-shadow: var(--an-shadow-lg);
  border-left: 1px solid var(--an-border-subtle);
  color: var(--an-text-primary);
  font-family: var(--an-font-sans);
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
@media (prefers-reduced-motion: reduce) {
  .annotate-panel,
  .annotate-panel * { transition-duration: 0.001ms !important; }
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
  padding: 14px 16px 12px;
  background: var(--an-glass);
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  border-bottom: 1px solid var(--an-border-subtle);
}
.annotate-panel-headleft {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.annotate-panel-headicon { color: var(--an-accent-text); flex: none; }
.annotate-panel-headtitle {
  font-weight: 700;
  font-size: 14px;
}
.annotate-panel-close {
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--an-r-md);
  background: transparent;
  color: var(--an-text-muted);
  cursor: pointer;
  transition: background-color var(--an-dur-hover) var(--an-ease-out), color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-close:hover {
  background: var(--an-accent-muted);
  color: var(--an-accent-text);
}
.annotate-panel-empty {
  padding: 48px 16px;
  text-align: center;
  color: var(--an-text-muted);
}
.annotate-panel-page {
  padding: 14px 16px;
  border-bottom: 1px solid var(--an-border-subtle);
}
.annotate-panel-page.is-current {
  box-shadow: inset 3px 0 0 var(--an-accent);
  background: var(--an-accent-muted);
}
.annotate-panel-pagehead {
  margin-bottom: 8px;
}
.annotate-panel-title {
  font-weight: 600;
  color: var(--an-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.annotate-panel-url {
  font-size: 11px;
  color: var(--an-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.annotate-panel-captured {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--an-success);
}
.annotate-panel-uncaptured {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
  font-size: 11px;
  color: var(--an-text-muted);
}
.annotate-panel-resnap {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 6px 11px;
  border-radius: var(--an-r-md);
  border: 1px solid var(--an-border-default);
  background: var(--an-bg-subtle);
  color: var(--an-text-secondary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--an-dur-hover) var(--an-ease-out), color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-resnap:hover {
  background: var(--an-accent-muted);
  color: var(--an-accent-text);
  border-color: var(--an-accent);
}
.annotate-panel-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.annotate-panel-none {
  font-size: 11px;
  color: var(--an-text-muted);
  padding: 2px 0;
}
.annotate-panel-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 6px 28px 6px 7px;
  border-radius: var(--an-r-md);
  cursor: pointer;
  transition: background-color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-row:hover {
  background: var(--an-bg-subtle);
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
  min-width: 24px;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--an-r-pill);
  font-weight: 700;
  font-size: 10px;
  line-height: 18px;
  text-align: center;
  color: var(--an-on-accent);
}
.annotate-panel-badge[data-accent='element'] {
  background: var(--an-info);
}
.annotate-panel-badge[data-accent='note'] {
  background: var(--an-gradient);
}
.annotate-panel-badge[data-accent='drawing'] {
  background: var(--an-bg-subtle);
  color: var(--an-text-muted);
  box-shadow: inset 0 0 0 1px var(--an-border-default);
}
.annotate-panel-rowtext {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--an-text-secondary);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.annotate-panel-del {
  position: absolute;
  top: 5px;
  right: 5px;
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--an-r-sm);
  background: transparent;
  color: var(--an-text-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--an-dur-hover) var(--an-ease-out), background-color var(--an-dur-hover) var(--an-ease-out), color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-row:hover .annotate-panel-del {
  opacity: 1;
}
.annotate-panel-del:hover {
  background: var(--an-error-muted);
  color: var(--an-error);
}
.annotate-panel-edit {
  flex: none;
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--an-r-sm);
  background: transparent;
  color: var(--an-text-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--an-dur-hover) var(--an-ease-out), background-color var(--an-dur-hover) var(--an-ease-out), color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-row:hover .annotate-panel-edit {
  opacity: 1;
}
.annotate-panel-edit:hover {
  background: var(--an-accent-muted);
  color: var(--an-accent-text);
}
.annotate-panel-editor {
  flex: 1 0 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
}
.annotate-panel-textarea {
  appearance: none;
  width: 100%;
  min-height: 58px;
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--an-r-md);
  border: 1px solid var(--an-border-default);
  background: var(--an-bg-subtle);
  color: var(--an-text-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  resize: vertical;
  outline: none;
  transition: border-color var(--an-dur-hover) var(--an-ease-out), box-shadow var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-textarea:focus {
  border-color: var(--an-accent);
  box-shadow: 0 0 0 3px var(--an-accent-muted);
}
.annotate-panel-editactions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.annotate-panel-editactions button {
  appearance: none;
  margin: 0;
  padding: 6px 14px;
  border-radius: var(--an-r-md);
  border: none;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--an-dur-hover) var(--an-ease-out);
}
.annotate-panel-save {
  background: var(--an-gradient);
  color: var(--an-on-accent);
  box-shadow: var(--an-shadow-accent);
}
.annotate-panel-save:hover {
  background: var(--an-gradient-hover);
}
.annotate-panel-cancel {
  background: transparent;
  color: var(--an-text-secondary);
}
.annotate-panel-cancel:hover {
  background: var(--an-accent-muted);
  color: var(--an-accent-text);
}
/* Visible keyboard focus on every interactive panel control (house accent ring). */
.annotate-panel-close:focus-visible,
.annotate-panel-resnap:focus-visible,
.annotate-panel-del:focus-visible,
.annotate-panel-edit:focus-visible,
.annotate-panel-save:focus-visible,
.annotate-panel-cancel:focus-visible,
.annotate-panel-prichip:focus-visible,
.annotate-panel-row:focus-visible {
  outline: 2px solid var(--an-accent);
  outline-offset: 2px;
}
`
