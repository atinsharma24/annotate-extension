// Content script assembly (Task 14). Wires the Shadow-DOM overlay + the three
// mode controllers (draw / select / text) to the persisted PageSession, handles
// SPA route changes, debounced/lifecycle persistence, toolbar actions, and the
// background HIDE_CHROME/SHOW_CHROME capture handshake.
//
// Not unit-tested (assembly only); structural correctness is enforced by
// typecheck + build, real-browser behavior by the E2E task.
import type { BBox, MsgResponse } from '../shared/types'
import { isInViewport } from '../shared/coords'
import { mountOverlay, type Mode } from './overlay'
import { PageSession } from './page-session'
import { DrawController } from './modes/draw'
import { SelectController } from './modes/select'
import { TextController } from './modes/text'

// Double-injection guard: the background may re-inject on navigation.
if ((window as unknown as { __annotateInjected?: boolean }).__annotateInjected) {
  // already running in this context — do nothing
} else {
  ;(window as unknown as { __annotateInjected?: boolean }).__annotateInjected = true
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

  function statusEl(): HTMLElement | null {
    return overlay.toolbarEl.querySelector('.annotate-status')
  }

  function updateStatus(): void {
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

  function flashStatus(text: string): void {
    const el = statusEl()
    if (!el) return
    if (statusTimer) clearTimeout(statusTimer)
    el.textContent = text
    statusTimer = setTimeout(() => {
      statusTimer = null
      updateStatus()
    }, 2500)
  }

  // --- mode surfaces (inside the annotation layer) -------------------------
  const layer = overlay.annotationLayerEl

  // Draw canvas: fixed, viewport-sized × dpr, always visible (so strokes show
  // in every mode) but only pointer-interactive in draw mode.
  const canvas = document.createElement('canvas')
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
  Object.assign(textSurface.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    display: 'none',
    zIndex: '2147483644',
  })
  layer.appendChild(textSurface)

  // --- controllers (PageSession-backed deps) -------------------------------
  const drawController = new DrawController({
    getDrawings: () => ps.page.drawings,
    addDrawing: (d) => {
      ps.addDrawing(d)
      updateStatus()
    },
    removeLast: () => {
      const d = ps.undoDrawing()
      updateStatus()
      return d
    },
    nextId: () => ps.nextId('D'),
    canvas,
  })

  const selectController = new SelectController({
    getPinned: () => ps.page.elements,
    addPinned: (e) => {
      ps.addPinned(e)
      updateStatus()
    },
    removePinned: (id) => {
      ps.removePinned(id)
      updateStatus()
    },
    nextId: () => ps.nextId('E'),
    annotationLayer: layer,
  }, selectSurface)

  const textController = new TextController({
    getNotes: () => ps.page.notes,
    addNote: (n) => {
      ps.addNote(n)
      updateStatus()
    },
    nextId: () => ps.nextId('N'),
    findPinnedAt: (vx, vy) => selectController.findPinnedAt(vx, vy),
    getElementBbox: (id) => ps.page.elements.find((e) => e.id === id)?.bbox_document ?? null,
    removeNote: (id) => {
      ps.removeNote(id)
      updateStatus()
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
  const onUndo = (): void => {
    drawController.undo()
  }

  const onCapture = (): void => {
    void (async () => {
      const notVisible = countOutOfViewport()
      if (notVisible > 0) {
        const ok = await confirmOnToolbar(
          `${notVisible} annotation${notVisible === 1 ? '' : 's'} not visible`,
          'Capture anyway',
        )
        if (!ok) return
      }
      await ps.flush()
      try {
        const res = (await chrome.runtime.sendMessage({
          kind: 'CAPTURE_PAGE',
          pageId: ps.page.page_id,
        })) as MsgResponse | undefined
        if (res && res.ok === false) {
          flashStatus(`Capture failed: ${res.error}`)
          return
        }
        const pageNum = ps.session.pages.indexOf(ps.page) + 1
        flashStatus(`Page ${pageNum} captured ✓`)
      } catch (err) {
        flashStatus('Capture failed')
        console.warn('[annotate] capture error', err)
      }
    })()
  }

  const onPublish = (): void => {
    void (async () => {
      await ps.flush()
      try {
        const res = (await chrome.runtime.sendMessage({ kind: 'PUBLISH' })) as
          | MsgResponse
          | undefined
        if (res && res.ok === false) {
          flashStatus(`Publish failed: ${res.error}`)
          return
        }
        flashStatus('Published ✓ — bundle downloaded')
        // Session is deleted by the background on success; tear down the overlay.
        setTimeout(() => {
          teardown()
          overlay.destroy()
        }, 1200)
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
      teardown()
      overlay.destroy()
    })()
  }

  overlay.hostEl.addEventListener('annotate:undo', onUndo)
  overlay.hostEl.addEventListener('annotate:capture', onCapture)
  overlay.hostEl.addEventListener('annotate:publish', onPublish)
  overlay.hostEl.addEventListener('annotate:discard', onDiscard)

  // --- pre-capture visibility check ----------------------------------------
  function countOutOfViewport(): number {
    const scroll = { x: window.scrollX, y: window.scrollY }
    const vp = { width: window.innerWidth, height: window.innerHeight }
    let n = 0
    for (const d of ps.page.drawings) {
      if (!isInViewport(pointsBBox(d.points), scroll, vp)) n++
    }
    for (const note of ps.page.notes) {
      if (note.anchor && !isInViewport(
        { x: note.anchor.x, y: note.anchor.y, w: 0, h: 0 }, scroll, vp)) n++
    }
    for (const el of ps.page.elements) {
      if (!isInViewport(el.bbox_document, scroll, vp)) n++
    }
    return n
  }

  // --- inline confirm on the toolbar ---------------------------------------
  function confirmOnToolbar(message: string, confirmLabel: string): Promise<boolean> {
    return new Promise((resolve) => {
      const bar = document.createElement('div')
      Object.assign(bar.style, {
        position: 'fixed',
        top: '56px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: '2147483647',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '8px 12px',
        borderRadius: '10px',
        background: 'rgba(24, 24, 28, 0.96)',
        color: '#e8e8ec',
        font: "13px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)',
      })
      const msg = document.createElement('span')
      msg.textContent = message
      const yes = document.createElement('button')
      yes.type = 'button'
      yes.textContent = confirmLabel
      const no = document.createElement('button')
      no.type = 'button'
      no.textContent = 'Cancel'
      for (const b of [yes, no]) {
        Object.assign(b.style, {
          cursor: 'pointer',
          border: 'none',
          borderRadius: '6px',
          padding: '5px 10px',
          font: 'inherit',
        })
      }
      Object.assign(yes.style, { background: '#4463f0', color: '#fff' })
      Object.assign(no.style, { background: 'rgba(255, 255, 255, 0.12)', color: '#e8e8ec' })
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

  // --- SPA route detection -------------------------------------------------
  let lastUrl = location.href

  // pushState / popstate / hashchange are genuine navigations → new page entry.
  const handleUrlChange = async (): Promise<void> => {
    if (location.href === lastUrl) return
    lastUrl = location.href
    await ps.onUrlChange(location.href, document.title)
    rerenderAll()
    updateStatus()
  }

  // replaceState rewrites the CURRENT history slot, so it updates the current
  // page entry in place rather than appending a new one.
  const handleReplaceUrl = (): void => {
    if (location.href === lastUrl) return
    lastUrl = location.href
    ps.updateCurrentUrl(location.href, document.title)
    rerenderAll()
    updateStatus()
  }

  const nativePush = history.pushState.bind(history)
  const nativeReplace = history.replaceState.bind(history)
  history.pushState = function (
    this: History,
    ...args: Parameters<History['pushState']>
  ): void {
    nativePush(...args)
    void handleUrlChange()
  }
  history.replaceState = function (
    this: History,
    ...args: Parameters<History['replaceState']>
  ): void {
    nativeReplace(...args)
    handleReplaceUrl()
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
      sendResponse({ ok: true })
    } else if (kind === 'SHOW_CHROME') {
      overlay.showChrome()
      sendResponse({ ok: true })
    }
    // Respond synchronously; no `return true` needed.
  }
  chrome.runtime.onMessage.addListener(messageHandler)

  // --- teardown ------------------------------------------------------------
  function teardown(): void {
    history.pushState = nativePush
    history.replaceState = nativeReplace
    window.removeEventListener('popstate', onPopState)
    window.removeEventListener('hashchange', onHashChange)
    window.removeEventListener('pagehide', onPageHide)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('resize', onResize)
    overlay.hostEl.removeEventListener('annotate:undo', onUndo)
    overlay.hostEl.removeEventListener('annotate:capture', onCapture)
    overlay.hostEl.removeEventListener('annotate:publish', onPublish)
    overlay.hostEl.removeEventListener('annotate:discard', onDiscard)
    canvas.removeEventListener('pointerdown', onCanvasPointerDown, true)
    textSurface.removeEventListener('click', onTextSurfaceClick)
    chrome.runtime.onMessage.removeListener(messageHandler)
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

  // --- E2E test hooks ------------------------------------------------------
  // Stripped from production builds (`__E2E__` inlines to `false`). Drives the
  // real controllers; bridged into the page's MAIN world so Playwright's
  // page.evaluate can reach it (content scripts run in an isolated world).
  if (__E2E__) installTestApi(selectController, textController, overlay, ps)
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
  overlay: ReturnType<typeof mountOverlay>,
  ps: PageSession,
): void {
  const impl: Record<string, (...args: never[]) => unknown> = {
    pinBySelector: ((sel: string): boolean => {
      const el = document.querySelector(sel)
      if (!el) return false
      selectController.pinElement(el)
      return true
    }) as (...args: never[]) => unknown,
    addFloatingNote: ((vx: number, vy: number, text: string): boolean => {
      textController.beginNote(vx, vy)
      textController.commitNote(text)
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
      overlay.toolbarEl.style.display !== 'none') as (...args: never[]) => unknown),
    // Mirrors onCapture's `await ps.flush()` — persist the in-memory page entry
    // to chrome.storage.local so the background's captureForTab/publishDryRun
    // hooks (which read storage) see it.
    flush: (((): Promise<void> => ps.flush()) as (...args: never[]) => unknown),
  }

  // Isolated-world handler: run the requested method (awaiting async ones) and
  // reply with the result.
  window.addEventListener('__annotate_test_call', (ev: Event) => {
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
  })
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

export {}
