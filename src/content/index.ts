// Content script assembly (Task 14). Wires the Shadow-DOM overlay + the three
// mode controllers (draw / select / text) to the persisted PageSession, handles
// SPA route changes, debounced/lifecycle persistence, toolbar actions, and the
// background HIDE_CHROME/SHOW_CHROME capture handshake.
//
// Not unit-tested (assembly only); structural correctness is enforced by
// typecheck + build, real-browser behavior by the E2E task.
import type { BBox, MsgResponse, DrawTool } from '../shared/types'
import { loadTheme, saveTheme } from '../shared/config'
import type { ThemePref } from '../shared/theme'
import { mountOverlay, type Mode } from './overlay'
import { PageSession } from './page-session'
import { DrawController } from './modes/draw'
import { SelectController } from './modes/select'
import { TextController } from './modes/text'
import { createPanel, type Panel, type JumpKind } from './panel'
import { createDebouncer } from './lib/debounce'
import { decideAutoCapture } from './lib/capture-defer'
import { UndoStack, undoFlashLabel, type UndoKind } from './lib/undo-stack'
import { icon } from './icons'

// Entry point. The CRXJS content-script loader calls this exported `onExecute`
// on EVERY chrome.scripting.executeScript into a tab — including a re-injection
// into the SAME document (reopen-after-discard, no navigation). The module body
// itself only evaluates once per document (the loader's dynamic import is
// cached), so mounting MUST happen here, not at module top level, or a
// same-context reopen would be a silent no-op. The __annotateInjected guard
// (reset to false in teardown) prevents a live overlay from double-mounting
// while still allowing a remount after teardown.
export function onExecute(): void {
  const w = window as unknown as { __annotateInjected?: boolean }
  if (w.__annotateInjected) return // already mounted in this document
  w.__annotateInjected = true
  void main()
}

async function main(): Promise<void> {
  const overlay = mountOverlay()

  let ps: PageSession
  try {
    ps = await PageSession.init(location.href, document.title)
  } catch (err) {
    // Background only injects with a session active; guard anyway.
    console.warn('[annotate] no active session — aborting content script', err)
    overlay.destroy()
    return
  }

  // --- status counter ------------------------------------------------------
  let statusTimer: ReturnType<typeof setTimeout> | null = null
  // Session review panel — lazily created on the first annotate:panel event.
  let panel: Panel | null = null

  function statusEl(): HTMLElement | null {
    return overlay.toolbarEl.querySelector('.annotate-status')
  }

  function updateStatus(): void {
    // These stay fresh even mid-flashStatus so the dot count / open panel never
    // drift from the session.
    overlay.setDotLabel(`${ps.session.pages.length}p`)
    if (panel && panel.isOpen) panel.refresh()
    const el = statusEl()
    if (!el || statusTimer) return
    const pins = ps.page.elements.length
    const notes = ps.page.notes.length
    const drawings = ps.page.drawings.length
    const pageNum = ps.session.pages.indexOf(ps.page) + 1
    let text = `${pins} pins · ${notes} notes · ${drawings} drawings · page ${pageNum}`
    // Soft cap hint (design §5): sessions past ~30 pages get sluggish; nudge the
    // user without blocking them.
    const pageCount = ps.session.pages.length
    if (pageCount >= 30) text += ` · Large session (${pageCount} pages)`
    el.textContent = text
  }

  function flashStatus(text: string, ms = 2500): void {
    const el = statusEl()
    if (!el) return
    if (statusTimer) clearTimeout(statusTimer)
    el.textContent = text
    statusTimer = setTimeout(() => {
      statusTimer = null
      updateStatus()
    }, ms)
  }

  // --- auto-snapshot (v1.2) -------------------------------------------------
  // Manual re-snapshot becomes an override: after ANY annotation mutation on the current
  // page we schedule a silent auto-capture 1500ms after the LAST mutation. This
  // removes the "forgot to snapshot" foot-gun the manual-only flow had.
  const AUTO_CAPTURE_MS = 1500
  // Upper bound on how long the auto-capture will wait for an open note editor
  // to close (see lib/capture-defer.ts). Generous on purpose: a normal note is
  // written in a few seconds, so this only ever trips when an editor has been
  // abandoned open — at which point taking the shot (and its brief hide) beats
  // leaving the page with no screenshot at all.
  const MAX_EDIT_DEFER_MS = 30_000
  /** Start of the current "waiting for the editor to close" streak, or null. */
  let captureDeferSince: number | null = null

  function currentPageAnnotationCount(): number {
    return ps.page.elements.length + ps.page.notes.length + ps.page.drawings.length
  }

  // Silent capture path shared by the auto-capture timer and publish-finalize.
  // No out-of-viewport confirm, no success toast; on {ok:false} (e.g. the
  // background's in-flight guard) we swallow — the next mutation reschedules.
  async function autoSnapshot(opts?: { flash?: boolean }): Promise<void> {
    if (currentPageAnnotationCount() === 0) return
    await ps.flush()
    try {
      const res = (await chrome.runtime.sendMessage({
        kind: 'CAPTURE_PAGE',
        pageId: ps.page.page_id,
      })) as MsgResponse | undefined
      if (res && res.ok === false) return
      if (opts?.flash) flashStatus('Auto-saved')
    } catch {
      // Best-effort — swallow; a later mutation (or publish) retries.
    }
  }

  const autoCapture = createDebouncer(() => {
    // Never snapshot while a note editor is open. The capture handshake hides
    // the editor for the whole screenshot round-trip, and since a fresh pin BOTH
    // arms this timer and opens an editor, the pin-armed capture would always
    // land on top of the editor the user is looking at — the "UI blinks after
    // selecting an element" bug. Re-arm instead: committing a note re-arms via
    // addNote → onAnnotationMutation, and Esc/empty-commit is picked up by the
    // next tick, so the shot lands once the editor is gone. decideAutoCapture
    // caps the wait so an abandoned editor can't block the page's snapshot.
    // (Forward-references textController, declared below — safe, this callback
    // only runs ≥1.5s after a mutation. Same pattern as addPinned's use of it.)
    const decision = decideAutoCapture(
      textController.isEditing,
      captureDeferSince,
      Date.now(),
      MAX_EDIT_DEFER_MS,
    )
    captureDeferSince = decision.since
    if (decision.defer) {
      autoCapture.schedule()
      return
    }
    void autoSnapshot({ flash: true })
  }, AUTO_CAPTURE_MS)

  // Drop a pending auto-capture AND its deferral streak together — a streak that
  // outlived its timer would otherwise make the next editor session inherit an
  // already-spent budget and capture immediately.
  function cancelAutoCapture(): void {
    autoCapture.cancel()
    captureDeferSince = null
  }

  // Called at every annotation mutation site (add/edit/move/delete): refresh the
  // status/panel AND (re)arm the trailing auto-capture.
  function onAnnotationMutation(): void {
    updateStatus()
    autoCapture.schedule()
  }

  // --- mode surfaces (inside the annotation layer) -------------------------
  const layer = overlay.annotationLayerEl

  // Draw canvas: fixed, viewport-sized × dpr, always visible (so strokes show
  // in every mode) but only pointer-interactive in draw mode.
  const canvas = document.createElement('canvas')
  canvas.className = 'annotate-cursor-draw'
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    zIndex: '2147483644',
  })
  layer.appendChild(canvas)

  // Select surface: transparent full-viewport hit target. Below the pin badges
  // (z 2147483643) so badge clicks still unpin; above the page.
  const selectSurface = document.createElement('div')
  selectSurface.className = 'annotate-cursor-select'
  Object.assign(selectSurface.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    display: 'none',
    zIndex: '2147483635',
  })
  layer.appendChild(selectSurface)

  // Text surface: transparent full-viewport hit target; above badges so a click
  // anywhere begins a note (findPinnedAt decides element vs floating).
  const textSurface = document.createElement('div')
  textSurface.className = 'annotate-cursor-text'
  Object.assign(textSurface.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    display: 'none',
    zIndex: '2147483644',
  })
  layer.appendChild(textSurface)

  // --- errors_in_last_10s (v1.6) --------------------------------------------
  // The MAIN-world collector dispatches a window CustomEvent ({ ts, kind }) per
  // ring-buffer entry. Keep a rolling window of arrival times for error-kind
  // entries (warnings excluded) so committed notes can be stamped with how many
  // errors fired in the 10s before the user wrote them. Listener removed in
  // teardown; missing collector simply means the count stays 0.
  const ERROR_WINDOW_MS = 10_000
  const recentErrorTimes: number[] = []
  const onCollectorEntry = (ev: Event): void => {
    const detail = (ev as CustomEvent).detail as { kind?: string } | undefined
    if (!detail || detail.kind === 'console.warn') return
    recentErrorTimes.push(Date.now())
    if (recentErrorTimes.length > 100) recentErrorTimes.shift()
  }
  window.addEventListener('__annotate_collector_entry', onCollectorEntry)
  const errorsInLast10s = (): number => {
    const cutoff = Date.now() - ERROR_WINDOW_MS
    return recentErrorTimes.filter((t) => t >= cutoff).length
  }

  // --- last-annotation undo (v1.5) -----------------------------------------
  // Per-page stack of creation events. Pushed only from the deps below that add a
  // NEW annotation (fresh pins, committed notes incl. the auto-note cadence,
  // finished drawings). Moves/edits are deliberately NOT tracked. Reset on URL
  // change (per-page undo). Popped by performUndo() below.
  const undoStack = new UndoStack()

  // --- controllers (PageSession-backed deps) -------------------------------
  const drawController = new DrawController({
    getDrawings: () => ps.page.drawings,
    addDrawing: (d) => {
      ps.addDrawing(d)
      undoStack.push({ kind: 'drawing', id: d.id })
      onAnnotationMutation()
    },
    removeLast: () => {
      const d = ps.undoDrawing()
      onAnnotationMutation()
      return d
    },
    updateDrawing: (d) => {
      ps.updateDrawing(d)
      onAnnotationMutation()
    },
    removeDrawing: (id) => {
      ps.removeFromPage(ps.page.page_id, 'drawings', id)
      onAnnotationMutation()
    },
    nextId: () => ps.nextId('D'),
    canvas,
  })

  const selectController = new SelectController({
    getPinned: () => ps.page.elements,
    addPinned: (e) => {
      ps.addPinned(e)
      undoStack.push({ kind: 'element', id: e.id })
      onAnnotationMutation()
      // Pin→note cadence: addPinned only fires on FRESH pins, so open a note
      // editor attached to the new pin. Esc or an empty commit skips it and the
      // pin stays (textController.beginNoteFor handles both).
      textController.beginNoteFor(e.id)
    },
    removePinned: (id) => {
      ps.removePinned(id)
      onAnnotationMutation()
    },
    nextId: () => ps.nextId('E'),
    annotationLayer: layer,
  }, selectSurface)

  const textController = new TextController({
    getNotes: () => ps.page.notes,
    addNote: (n) => {
      // Central creation site (floating, element-attached, pin→note cadence all
      // land here): stamp the error count observed in the 10s before commit.
      n.errors_in_last_10s = errorsInLast10s()
      ps.addNote(n)
      undoStack.push({ kind: 'note', id: n.id })
      onAnnotationMutation()
    },
    nextId: () => ps.nextId('N'),
    findPinnedAt: (vx, vy) => selectController.findPinnedAt(vx, vy),
    getElementBbox: (id) => ps.page.elements.find((e) => e.id === id)?.bbox_document ?? null,
    removeNote: (id) => {
      ps.removeNote(id)
      onAnnotationMutation()
    },
    annotationLayer: layer,
  })

  drawController.attach()
  selectController.attach(selectSurface)

  // Set the current draw color at stroke start (capture phase runs before the
  // DrawController's own bubble-phase pointerdown handler).
  const onCanvasPointerDown = (): void => {
    drawController.setColor(overlay.color)
  }
  canvas.addEventListener('pointerdown', onCanvasPointerDown, true)

  // Text surface: click → begin a note there; lift the editor above the surface
  // so its textarea is interactive.
  //
  // Interaction model (kept coherent across all three modes):
  //   • The note editor and each note box's × delete button render ABOVE the
  //     text surface (z-index in OVERLAY_CSS) and carry pointer-events: auto,
  //     so their own clicks land on them directly and never reach the surface.
  //   • A note BOX body stays click-through (pointer-events: none), so a click
  //     on the note text falls through to the surface. To avoid the "double
  //     open" irritation (opening a second editor on top of an existing note or
  //     the open editor), we hit-test the click against the rendered note/editor
  //     rects first and bail if it lands on one — letting the × button or the
  //     editor handle the interaction instead.
  const clickHitsNoteOrEditor = (clientX: number, clientY: number): boolean => {
    const nodes = layer.querySelectorAll('[data-note-id], .annotate-note-editor')
    for (const node of Array.from(nodes)) {
      const r = (node as HTMLElement).getBoundingClientRect()
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return true
      }
    }
    return false
  }
  const onTextSurfaceClick = (e: MouseEvent): void => {
    if (clickHitsNoteOrEditor(e.clientX, e.clientY)) return
    textController.beginNote(e.clientX, e.clientY)
    const editor = layer.querySelector('.annotate-note-editor') as HTMLElement | null
    if (editor) editor.style.zIndex = '2147483646'
  }
  textSurface.addEventListener('click', onTextSurfaceClick)

  // --- selection × (delete affordance for a selected drawing) --------------
  // Lives in the annotation layer at DOCUMENT coords so it scrolls glued to the
  // shape. pointer-events:auto + a z above the canvas so its click lands on it,
  // not the draw surface. Hidden on capture by clearing the selection (see the
  // HIDE_CHROME handler below) since the annotation layer itself is NOT hidden.
  const selDelBtn = document.createElement('button')
  selDelBtn.type = 'button'
  selDelBtn.className = 'annotate-sel-delete'
  selDelBtn.setAttribute('aria-label', 'Delete selection')
  selDelBtn.innerHTML = icon('x', { size: 14 })
  // Appearance (gradient tile, focus ring) is tokenized in OVERLAY_CSS; only the
  // document-space position is set imperatively (onSelectionChange). Hidden until
  // a shape is selected.
  selDelBtn.style.display = 'none'
  layer.appendChild(selDelBtn)

  const onSelDelClick = (e: MouseEvent): void => {
    e.stopPropagation()
    drawController.deleteSelected()
    onAnnotationMutation()
  }
  selDelBtn.addEventListener('click', onSelDelClick)

  drawController.onSelectionChange((id, bbox) => {
    if (!id || !bbox) {
      selDelBtn.style.display = 'none'
      return
    }
    selDelBtn.style.display = 'flex'
    selDelBtn.style.left = `${bbox.x + bbox.w - 4}px`
    selDelBtn.style.top = `${bbox.y - 18}px`
  })

  // Returns true when a keystroke is going into a text field — page inputs OR
  // the shadow-DOM note/panel editors (which retarget to the host at window
  // scope). Shared by the Esc and Delete/Backspace handlers below.
  const typingInField = (e: KeyboardEvent): boolean => {
    const lt = e.target as HTMLElement | null
    if (lt && (lt.tagName === 'TEXTAREA' || lt.tagName === 'INPUT' || lt.isContentEditable))
      return true
    const st = overlay.shadow.activeElement as HTMLElement | null
    return !!(st && (st.tagName === 'TEXTAREA' || st.tagName === 'INPUT'))
  }

  // Esc → the real "pause": drop to browse mode (releases all input surfaces),
  // cancelling any pending note editor and clearing the draw selection. No-op
  // when already browsing or while typing (the editor's own Esc cancels there).
  // Delete/Backspace deletes the selected shape — only in draw mode.
  const onKeyDown = (e: KeyboardEvent): void => {
    // Cmd/Ctrl+Z → last-annotation undo (same path as the toolbar ↩). Guarded so
    // it never steals a text field's native undo: typingInField covers page
    // inputs AND the shadow note/panel editors, so while the note editor is open
    // plain textarea undo wins there.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      if (typingInField(e)) return
      e.preventDefault()
      performUndo()
      return
    }
    if (e.key === 'Escape') {
      if (overlay.mode === 'browse') return
      if (typingInField(e)) return
      e.preventDefault()
      textController.cancelNote()
      drawController.select(null)
      overlay.setMode('browse')
      return
    }
    if (e.key !== 'Delete' && e.key !== 'Backspace') return
    if (overlay.mode !== 'draw' || !drawController.selectedId) return
    if (typingInField(e)) return
    e.preventDefault()
    drawController.deleteSelected()
    onAnnotationMutation()
  }
  window.addEventListener('keydown', onKeyDown, true)

  // --- session review panel (lazy) + jump-to highlight ---------------------
  function flashHighlight(bbox: BBox): void {
    const flash = document.createElement('div')
    Object.assign(flash.style, {
      position: 'absolute',
      left: `${bbox.x - 4}px`,
      top: `${bbox.y - 4}px`,
      width: `${bbox.w + 8}px`,
      height: `${bbox.h + 8}px`,
      border: '2px solid var(--an-accent)',
      borderRadius: 'var(--an-r-md)',
      boxShadow: '0 0 0 4px rgba(var(--an-accent-rgb), 0.25)',
      pointerEvents: 'none',
      zIndex: '2147483645',
    })
    layer.appendChild(flash)
    setTimeout(() => flash.remove(), 1200)
  }

  function panelJumpTo(kind: JumpKind, pageId: string, id: string): void {
    // Jump only makes sense for the current page (others aren't rendered here).
    if (pageId !== ps.page.page_id) return
    let bbox: BBox | null = null
    if (kind === 'element') {
      bbox = ps.page.elements.find((el) => el.id === id)?.bbox_document ?? null
    } else if (kind === 'note') {
      const n = ps.page.notes.find((note) => note.id === id)
      if (n?.anchor) bbox = { x: n.anchor.x, y: n.anchor.y, w: 0, h: 0 }
      else if (n?.attached_to)
        bbox = ps.page.elements.find((el) => el.id === n.attached_to)?.bbox_document ?? null
    } else {
      const d = ps.page.drawings.find((dr) => dr.id === id)
      if (d) bbox = pointsBBox(d.points)
    }
    if (!bbox) return
    window.scrollTo({ top: Math.max(0, bbox.y - 120), behavior: 'smooth' })
    flashHighlight(bbox)
  }

  function afterPanelDelete(pageId: string, kind: 'elements' | 'drawings' | 'notes'): void {
    if (pageId === ps.page.page_id) {
      if (kind === 'elements') selectController.renderAll()
      else if (kind === 'drawings') drawController.renderAll()
      else textController.renderAll()
    }
    onAnnotationMutation() // refreshes status/panel and re-arms auto-capture
  }

  const onPanel = (): void => {
    if (!panel) {
      panel = createPanel({
        getSession: () => ps.session,
        getCurrentPageId: () => ps.page.page_id,
        onDeleteElement: (pageId, id) => {
          // Cascade: removing an element drops its attached notes too (kept
          // consistent with the undo path — no orphan notes on a dead element).
          const removedNotes = ps.removeElementCascade(pageId, id)
          afterPanelDelete(pageId, 'elements')
          if (removedNotes.length > 0) afterPanelDelete(pageId, 'notes')
        },
        onDeleteDrawing: (pageId, id) => {
          ps.removeFromPage(pageId, 'drawings', id)
          afterPanelDelete(pageId, 'drawings')
        },
        onDeleteNote: (pageId, id) => {
          ps.removeFromPage(pageId, 'notes', id)
          afterPanelDelete(pageId, 'notes')
        },
        onEditNote: (pageId, id, text, priority) => {
          ps.editNoteInPage(pageId, id, text, priority)
          if (pageId === ps.page.page_id) textController.renderAll()
          onAnnotationMutation()
          panel?.refresh()
        },
        onJumpTo: (kind, pageId, id) => panelJumpTo(kind, pageId, id),
        onResnapshot: () => resnapshotPage(),
        onFullSnapshot: () => resnapshotPage(true),
      })
      overlay.chromeLayerEl.appendChild(panel.el)
      panel.refresh()
      panel.open()
    } else {
      panel.toggle()
    }
  }
  overlay.hostEl.addEventListener('annotate:panel', onPanel)

  // --- shape tool + minimize/restore ---------------------------------------
  const onTool = (e: Event): void => {
    const tool = (e as CustomEvent<{ tool?: DrawTool }>).detail?.tool
    if (tool) drawController.setTool(tool)
  }
  overlay.hostEl.addEventListener('annotate:tool', onTool)

  // --- theme toggle (toolbar sun/moon) -------------------------------------
  const onThemeToggle = (): void => {
    const cur = overlay.hostEl.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
    const next: ThemePref = cur === 'dark' ? 'light' : 'dark'
    overlay.setTheme(next)
    void saveTheme(next).catch(() => {})
  }
  overlay.hostEl.addEventListener('annotate:theme', onThemeToggle)

  const onMinimize = (): void => {
    // Minimize is a real pause: drop to browse first so the page is fully
    // interactive while the toolbar is collapsed, THEN hide the chrome.
    overlay.setMode('browse')
    overlay.setMinimized(true)
    void persistMinimized(true)
  }
  const onRestore = (): void => {
    void persistMinimized(false)
    updateStatus()
  }
  overlay.hostEl.addEventListener('annotate:minimize', onMinimize)
  overlay.hostEl.addEventListener('annotate:restore', onRestore)

  async function persistMinimized(v: boolean): Promise<void> {
    try {
      await chrome.storage.session.set({ toolbar_min: v })
    } catch {
      // storage.session may be unavailable; minimize still works in-page.
    }
  }

  // --- layout sizing -------------------------------------------------------
  function sizeCanvas(): void {
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.floor(window.innerWidth * dpr)
    canvas.height = Math.floor(window.innerHeight * dpr)
    canvas.style.width = `${window.innerWidth}px`
    canvas.style.height = `${window.innerHeight}px`
  }

  // Absolutely-positioned annotation children live in document space, so the
  // layer must be as tall as the document (no transforms/filters — the text
  // editor relies on position: fixed).
  function updateLayerHeight(): void {
    layer.style.height = `${document.documentElement.scrollHeight}px`
  }

  function rerenderAll(): void {
    selectController.renderAll()
    textController.renderAll()
    drawController.renderAll()
    updateLayerHeight()
  }

  // --- mode switching ------------------------------------------------------
  // In 'browse' mode ALL three surfaces go pointer-events:none and the
  // select/text surfaces are display:none, so nothing intercepts page input —
  // links navigate, buttons click, forms type. The draw canvas STAYS in the DOM
  // and visible (pointer-events:none) so existing strokes keep rendering; pins,
  // note boxes and their × delete buttons live in the annotation layer (whose
  // pointer-events opt-ins are independent of these surfaces) and stay usable.
  function applyMode(m: Mode): void {
    canvas.style.pointerEvents = m === 'draw' ? 'auto' : 'none'
    selectSurface.style.pointerEvents = m === 'select' ? 'auto' : 'none'
    selectSurface.style.display = m === 'select' ? 'block' : 'none'
    textSurface.style.pointerEvents = m === 'text' ? 'auto' : 'none'
    textSurface.style.display = m === 'text' ? 'block' : 'none'
    if (m === 'draw') {
      drawController.setColor(overlay.color)
      drawController.renderAll()
    }
  }
  overlay.onModeChange(applyMode)

  // --- toolbar actions (CustomEvents on the host) --------------------------
  // True last-annotation undo (v1.5): pop the most recent LIVE creation on the
  // CURRENT page and remove it via its own removal path, rerendering just the
  // affected controller. Panel/× may have already deleted the popped id — the
  // stack skips dead entries. Undoing a pinned element cascades its attached
  // notes (a note pointing at a dead element id would be an orphan).
  const isLive = (kind: UndoKind, id: string): boolean => {
    if (kind === 'element') return ps.page.elements.some((e) => e.id === id)
    if (kind === 'note') return ps.page.notes.some((n) => n.id === id)
    return ps.page.drawings.some((d) => d.id === id)
  }
  const attachedNoteIds = (elementId: string): string[] =>
    ps.page.notes.filter((n) => n.attached_to === elementId).map((n) => n.id)

  const performUndo = (): void => {
    const popped = undoStack.pop({ isLive, attachedNoteIds })
    if (!popped) {
      flashStatus('Nothing to undo')
      return
    }
    const { entry, cascadeNoteIds } = popped
    if (entry.kind === 'element') {
      // The pin→note cadence opened an editor for this pin; undoing the pin must
      // take that editor with it. Otherwise it outlives its element and a later
      // commit would attach the note to a deleted id — the orphan the
      // removeElementCascade below already guards against for committed notes.
      textController.cancelNoteFor(entry.id)
      ps.removeElementCascade(ps.page.page_id, entry.id)
      selectController.renderAll()
      if (cascadeNoteIds.length > 0) textController.renderAll()
    } else if (entry.kind === 'note') {
      ps.removeNote(entry.id)
      textController.renderAll()
    } else {
      ps.removeFromPage(ps.page.page_id, 'drawings', entry.id)
      drawController.select(null)
      drawController.renderAll()
    }
    onAnnotationMutation()
    flashStatus(undoFlashLabel(popped))
  }

  const onUndo = (): void => {
    performUndo()
  }

  // Silent re-snapshot of the CURRENT page (panel action). No out-of-viewport
  // confirm — auto-snapshot owns the "forgot to capture" foot-gun now; this is a
  // deliberate refresh of a stale screenshot. Flashes a lightweight confirmation.
  function resnapshotPage(fullPage = false): void {
    void (async () => {
      await ps.flush()
      // Full-page scroll-and-stitch takes several seconds and visibly scrolls the
      // page, so announce it (viewport re-snapshot stays silent-ish).
      if (fullPage) flashStatus('Capturing full page…', 8000)
      try {
        const res = (await chrome.runtime.sendMessage({
          kind: 'CAPTURE_PAGE',
          pageId: ps.page.page_id,
          fullPage,
        })) as MsgResponse | undefined
        if (res && res.ok === false) {
          flashStatus(`Snapshot failed: ${res.error}`)
          return
        }
        flashStatus(fullPage ? 'Full page captured' : 'Re-snapshotted')
        // Refresh the panel so the current page's "captured" marker updates.
        if (panel && panel.isOpen) panel.refresh()
      } catch (err) {
        flashStatus('Snapshot failed')
        console.warn('[annotate] re-snapshot error', err)
      }
    })()
  }

  const onPublish = (): void => {
    void (async () => {
      // Two-step inline confirm — publish exports EVERY page and ends the
      // session, so guard the mis-click (dogfood round 3).
      const n = ps.session.pages.length
      const ok = await confirmOnToolbar(`Export ${n} page${n === 1 ? '' : 's'}?`, 'Export')
      if (!ok) return
      // Finalize: cancel any pending auto-capture and take one fresh silent
      // snapshot so the newest annotation state ships (ignore failure). This
      // path deliberately ignores the "defer while editing" rule — the session
      // is ending, so a still-open editor gets hidden for the shot rather than
      // costing the user their final capture.
      cancelAutoCapture()
      await autoSnapshot()
      await ps.flush()
      try {
        const res = (await chrome.runtime.sendMessage({ kind: 'PUBLISH' })) as
          | MsgResponse
          | undefined
        if (res && res.ok === false) {
          flashStatus(`Publish failed: ${res.error}`)
          return
        }
        flashStatus('Published — bundle downloaded')
        // Session is deleted by the background on success; tear down the overlay.
        // (The background excludes this sender tab from its SESSION_ENDED
        // broadcast, so we keep the flash + delay and end the session ourselves.)
        setTimeout(() => endSession(), 1200)
      } catch (err) {
        flashStatus('Publish failed')
        console.warn('[annotate] publish error', err)
      }
    })()
  }

  const onDiscard = (): void => {
    void (async () => {
      const ok = await confirmOnToolbar('Discard this session?', 'Discard')
      if (!ok) return
      try {
        await chrome.runtime.sendMessage({ kind: 'DISCARD' })
      } catch (err) {
        console.warn('[annotate] discard error', err)
      }
      endSession()
    })()
  }

  overlay.hostEl.addEventListener('annotate:undo', onUndo)
  overlay.hostEl.addEventListener('annotate:publish', onPublish)
  overlay.hostEl.addEventListener('annotate:discard', onDiscard)

  // --- inline confirm on the toolbar ---------------------------------------
  function confirmOnToolbar(message: string, confirmLabel: string): Promise<boolean> {
    return new Promise((resolve) => {
      const bar = document.createElement('div')
      bar.className = 'annotate-confirm'
      const msg = document.createElement('span')
      msg.textContent = message
      const yes = document.createElement('button')
      yes.type = 'button'
      yes.className = 'annotate-confirm-yes'
      yes.textContent = confirmLabel
      const no = document.createElement('button')
      no.type = 'button'
      no.className = 'annotate-confirm-cancel'
      no.textContent = 'Cancel'
      const done = (v: boolean): void => {
        bar.remove()
        resolve(v)
      }
      yes.addEventListener('click', () => done(true))
      no.addEventListener('click', () => done(false))
      bar.append(msg, yes, no)
      // Direct child of chrome layer → pointer-events: auto (and hidden on capture).
      overlay.chromeLayerEl.appendChild(bar)
    })
  }

  // --- SPA route detection (v1.4) ------------------------------------------
  // Real SPAs call history.pushState in the page's MAIN world; a content script
  // patching history in its ISOLATED world never sees those calls (the earlier
  // monkey-patch was dead weight on real apps — the Vector dogfood bug). Instead:
  //   • Primary: the Navigation API. `navigatesuccess` fires for pushState,
  //     replaceState, hash changes AND back/forward, and the `window.navigation`
  //     object is per-world but receives events for the underlying traversal, so
  //     a content script hears MAIN-world route changes here.
  //   • Fallback (no Navigation API): poll location.href every 500ms.
  //   • Belt: popstate/hashchange are genuine cross-world DOM events; keep them,
  //     deduped by the lastUrl guard (which updates synchronously before any
  //     await, so overlapping signals for the same URL collapse to one handler).
  // With URL-keyed continuity (page-session v1.4) there is no push-vs-replace
  // distinction: ANY url change routes through the one rebind-or-create handler.
  let lastUrl = location.href

  const handleUrlChange = async (): Promise<void> => {
    if (location.href === lastUrl) return
    lastUrl = location.href // sync guard update BEFORE any await → collapses dupes
    // The pending auto-capture targets the page we're leaving — drop it. The new
    // page re-arms its own on the first mutation there.
    cancelAutoCapture()
    // A half-typed note editor belongs to the page we're leaving — drop it so it
    // can't bleed onto the next view.
    textController.cancelNote()
    // Rebind (or create) the entry for the new URL, then clear every rendered
    // annotation and repaint from the (re)bound entry — returning to a page shows
    // its feedback again; leaving hides it.
    await ps.onUrlChange(location.href, document.title)
    // Undo is per-page: the events on the stack belong to the page we just left.
    undoStack.clear()
    rerenderAll()
    updateStatus() // also refreshes the panel if it's open
    if (panel && panel.isOpen) panel.refresh()
  }

  const nav = (window as unknown as { navigation?: NavigationLike }).navigation
  let urlPollTimer: ReturnType<typeof setInterval> | null = null
  const onNavSuccess = (): void => {
    void handleUrlChange()
  }
  if (nav) {
    nav.addEventListener('navigatesuccess', onNavSuccess)
  } else {
    urlPollTimer = setInterval(() => {
      void handleUrlChange()
    }, 500)
  }
  const onPopState = (): void => {
    void handleUrlChange()
  }
  const onHashChange = (): void => {
    void handleUrlChange()
  }
  window.addEventListener('popstate', onPopState)
  window.addEventListener('hashchange', onHashChange)

  // --- persistence lifecycle -----------------------------------------------
  const onPageHide = (): void => {
    void ps.flush()
  }
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') void ps.flush()
  }
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('visibilitychange', onVisibility)

  // --- resize --------------------------------------------------------------
  const onResize = (): void => {
    sizeCanvas()
    drawController.renderAll()
    updateLayerHeight()
  }
  window.addEventListener('resize', onResize)

  // --- background capture handshake ----------------------------------------
  const messageHandler = (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (r?: MsgResponse) => void,
  ): void => {
    const kind = (message as { kind?: string } | null)?.kind
    if (kind === 'HIDE_CHROME') {
      overlay.hideChrome()
      selectController.clearHover()
      // The selection × lives in the (un-hidden) annotation layer, so clear the
      // selection to keep it out of the capture. The panel is chrome → hidden.
      drawController.select(null)
      // The note editor ALSO lives in the annotation layer (not the chrome
      // layer), so overlay.hideChrome() doesn't touch it — a half-typed note
      // would burn into the (auto-)snapshot. Hide it without discarding the
      // user's text; restore on SHOW_CHROME.
      textController.hideEditor()
      sendResponse({ ok: true })
    } else if (kind === 'SHOW_CHROME') {
      overlay.showChrome()
      textController.showEditor()
      sendResponse({ ok: true })
    } else if (kind === 'SESSION_ENDED') {
      // The session was published/discarded from the popup (this tab isn't the
      // sender, so nothing tore us down locally). Remove the now-dead overlay and
      // reset the injection guard so a later reopen can re-mount in this tab.
      endSession()
      sendResponse({ ok: true })
    }
    // Respond synchronously; no `return true` needed.
  }
  chrome.runtime.onMessage.addListener(messageHandler)

  // --- teardown ------------------------------------------------------------
  // Idempotent session end: unwire everything and drop the overlay exactly once.
  // Reached from three places that can race — the toolbar publish (delayed) and
  // discard paths, and the background's SESSION_ENDED message — so guard it.
  let ended = false
  function endSession(): void {
    if (ended) return
    ended = true
    teardown()
    overlay.destroy()
  }

  function teardown(): void {
    if (nav) nav.removeEventListener('navigatesuccess', onNavSuccess)
    if (urlPollTimer !== null) {
      clearInterval(urlPollTimer)
      urlPollTimer = null
    }
    window.removeEventListener('popstate', onPopState)
    window.removeEventListener('hashchange', onHashChange)
    window.removeEventListener('pagehide', onPageHide)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('resize', onResize)
    overlay.hostEl.removeEventListener('annotate:undo', onUndo)
    overlay.hostEl.removeEventListener('annotate:publish', onPublish)
    overlay.hostEl.removeEventListener('annotate:discard', onDiscard)
    canvas.removeEventListener('pointerdown', onCanvasPointerDown, true)
    textSurface.removeEventListener('click', onTextSurfaceClick)
    selDelBtn.removeEventListener('click', onSelDelClick)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('__annotate_collector_entry', onCollectorEntry)
    overlay.hostEl.removeEventListener('annotate:panel', onPanel)
    overlay.hostEl.removeEventListener('annotate:tool', onTool)
    overlay.hostEl.removeEventListener('annotate:minimize', onMinimize)
    overlay.hostEl.removeEventListener('annotate:restore', onRestore)
    chrome.runtime.onMessage.removeListener(messageHandler)
    cancelAutoCapture()
    if (statusTimer) {
      clearTimeout(statusTimer)
      statusTimer = null
    }
    drawController.detach()
    selectController.detach()
    ;(window as unknown as { __annotateInjected?: boolean }).__annotateInjected = false
  }

  // --- boot: size, rehydrate, render ---------------------------------------
  sizeCanvas()
  applyMode(overlay.mode)
  rerenderAll()
  updateStatus()

  // Restore the minimized chrome state (survives navigation via storage.session,
  // not a browser restart).
  try {
    const { toolbar_min } = await chrome.storage.session.get('toolbar_min')
    if (toolbar_min) overlay.setMinimized(true)
  } catch {
    // storage.session unavailable — start expanded.
  }

  // Resume toast: a multi-page session means we've been navigating and came back.
  if (ps.session.pages.length > 1) {
    overlay.toast(`Session resumed — page ${ps.session.pages.length}`)
  }

  // First-run hint: show once per install, tracked by a storage.local flag.
  try {
    const { hint_shown } = await chrome.storage.local.get('hint_shown')
    if (!hint_shown) {
      overlay.showHint()
      await chrome.storage.local.set({ hint_shown: true })
    }
  } catch {
    // storage.local unavailable — skip the hint rather than block boot.
  }

  // --- E2E test hooks ------------------------------------------------------
  // Stripped from production builds (`__E2E__` inlines to `false`). Drives the
  // real controllers; bridged into the page's MAIN world so Playwright's
  // page.evaluate can reach it (content scripts run in an isolated world).
  if (__E2E__) installTestApi(selectController, textController, drawController, overlay, ps)
}

/**
 * Isolated-world half of the E2E test bridge. The content script runs in an
 * isolated world Playwright's page.evaluate cannot reach, so the MAIN-world
 * `window.__annotateTestApi` shim (injected by the background's startSessionForTab
 * hook) round-trips over CustomEvents to this handler, which drives the real
 * select/text controllers. E2E-only: only called from inside `if (__E2E__)`, so
 * it tree-shakes away in production.
 */
function installTestApi(
  selectController: SelectController,
  textController: TextController,
  drawController: DrawController,
  overlay: ReturnType<typeof mountOverlay>,
  ps: PageSession,
): void {
  const impl: Record<string, (...args: never[]) => unknown> = {
    // Drive the real DrawController: select the rect tool and synthesize a
    // down→move→up gesture in viewport coords (scroll 0 in tests → doc coords).
    drawRect: ((x1: number, y1: number, x2: number, y2: number): boolean => {
      drawController.setTool('rect')
      drawController.pointerDown(x1, y1)
      drawController.pointerMove(x2, y2)
      drawController.pointerUp()
      return true
    }) as (...args: never[]) => unknown,
    pinBySelector: ((sel: string): boolean => {
      const el = document.querySelector(sel)
      if (!el) return false
      selectController.pinElement(el)
      return true
    }) as (...args: never[]) => unknown,
    addFloatingNote: ((vx: number, vy: number, text: string, priority?: 1 | 2 | 3): boolean => {
      textController.beginNote(vx, vy)
      if (priority) textController.setPendingPriority(priority)
      textController.commitNote(text)
      return true
    }) as (...args: never[]) => unknown,
    // Drive the real undo via the SAME event path the toolbar ↩ uses, so the E2E
    // exercises the wiring end-to-end (dispatch → onUndo → performUndo).
    undo: ((): boolean => {
      overlay.hostEl.dispatchEvent(new CustomEvent('annotate:undo'))
      return true
    }) as (...args: never[]) => unknown,
    addElementNote: ((pinId: string, text: string): boolean => {
      const pin = ps.page.elements.find((e) => e.id === pinId)
      if (!pin) return false
      const b = pin.bbox_document
      // Aim the note at the pin's viewport center so findPinnedAt attaches it.
      textController.beginNote(
        b.x - (window.scrollX || 0) + b.w / 2,
        b.y - (window.scrollY || 0) + b.h / 2,
      )
      textController.commitNote(text)
      return true
    }) as (...args: never[]) => unknown,
    getToolbarVisible: (((): boolean =>
      overlay.toolbarEl.style.visibility !== 'hidden') as (...args: never[]) => unknown),
    // Rendered pin badges on the CURRENT view (SPA nav proof: badges clear when a
    // route change is detected and repaint when a seen route is rebound).
    pinBadgeCount: (((): number =>
      overlay.annotationLayerEl.querySelectorAll('button[data-pin-id]').length) as (
      ...args: never[]
    ) => unknown),
    // 1-based index of the current page entry + its URL (SPA nav proof: a new
    // route bumps the page number; returning to a seen route restores its index).
    currentPageNum: (((): number =>
      ps.session.pages.indexOf(ps.page) + 1) as (...args: never[]) => unknown),
    currentUrl: (((): string => ps.page.url) as (...args: never[]) => unknown),
    // Mirrors onCapture's `await ps.flush()` — persist the in-memory page entry
    // to chrome.storage.local so the background's captureForTab/publishDryRun
    // hooks (which read storage) see it.
    flush: (((): Promise<void> => ps.flush()) as (...args: never[]) => unknown),
  }

  // Isolated-world handler: run the requested method (awaiting async ones) and
  // reply with the result. Reopen-after-discard re-injects the content script
  // into the SAME isolated world (no navigation), so a prior main()'s handler is
  // still attached and bound to torn-down controllers — remove it before adding
  // the fresh one, or a single test call would drive both the live and the dead
  // controllers.
  const testHandlerKey = '__annotate_test_call_handler'
  const g = window as unknown as Record<string, EventListener | undefined>
  const prev = g[testHandlerKey]
  if (prev) window.removeEventListener('__annotate_test_call', prev)
  const testCallHandler: EventListener = (ev: Event) => {
    const detail = (ev as CustomEvent).detail as {
      id: number
      method: string
      args: never[]
    }
    void (async () => {
      let ok = true
      let value: unknown
      try {
        const fn = impl[detail.method]
        if (!fn) throw new Error(`unknown test method: ${detail.method}`)
        value = await fn(...(detail.args ?? []))
      } catch (err) {
        ok = false
        value = String(err)
      }
      window.dispatchEvent(
        new CustomEvent('__annotate_test_ret', { detail: { id: detail.id, ok, value } }),
      )
    })()
  }
  window.addEventListener('__annotate_test_call', testCallHandler)
  g[testHandlerKey] = testCallHandler
}

// Minimal shape of the Navigation API we rely on. Feature-detected at runtime
// (`window.navigation`); typed narrowly here so we don't depend on the DOM lib
// shipping the full Navigation typings across TS versions.
interface NavigationLike {
  addEventListener(type: 'navigatesuccess', listener: () => void): void
  removeEventListener(type: 'navigatesuccess', listener: () => void): void
}

// --- helpers ---------------------------------------------------------------
function pointsBBox(points: [number, number][]): BBox {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}
