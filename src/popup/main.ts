// src/popup/main.ts
// Action-popup entry point: the single way to start/resume, export, or discard a
// session now that the manifest has a default_popup. Kept intentionally thin —
// all decision/formatting logic lives in ./render (unit-tested); this file is
// just DOM wiring and message round-trips.
import type { Msg, MsgResponse } from '../shared/types'
import {
  describeStatus,
  stateFromResponse,
  describeOutbox,
  describeSubmitSuccess,
  describeSubmitError,
  type StatusData,
  type SubmitOutcomeData,
} from './render'

const RESTRICTED_MSG = "Can't annotate this page (browser pages are blocked)."

const app = document.getElementById('app') as HTMLElement

function send(msg: Msg): Promise<MsgResponse> {
  return chrome.runtime.sendMessage(msg) as Promise<MsgResponse>
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  Object.assign(node, props)
  for (const c of children) node.append(c)
  return node
}

function clear(): void {
  app.replaceChildren()
}

function showMessage(text: string, kind: 'error' | 'ok' = 'error'): HTMLParagraphElement {
  const p = el('p', { className: `msg ${kind === 'ok' ? 'msg-ok' : 'msg-error'}`, textContent: text })
  app.append(p)
  return p
}

/** Fire START_SESSION and either close on success or surface the error inline. */
async function startSession(button: HTMLButtonElement): Promise<void> {
  button.disabled = true
  const res = await send({ kind: 'START_SESSION' })
  if (res.ok) {
    window.close()
    return
  }
  button.disabled = false
  if (stateFromResponse(res) === 'restricted') showMessage(RESTRICTED_MSG)
  else showMessage(res.error || 'Could not start annotating.')
}

// --- Queued/dead Orbiter report banner ----------------------------------------

function buildOutboxSection(data: StatusData | undefined): HTMLElement | null {
  const outbox = data?.outbox
  const text = describeOutbox(outbox, Date.now())
  if (!text || !outbox) return null

  const wrap = el('div', { className: 'actions' })
  wrap.append(
    el('p', { className: `msg${outbox.state === 'dead' ? ' msg-error' : ''}`, textContent: text }),
  )
  // Recovery controls for BOTH states: a queued report auto-retries but the
  // user still needs an escape hatch (salvage it as a zip, or drop it so a new
  // session can be submitted); a dead report has exhausted its retries.
  const download = el('button', { className: 'btn-ghost', textContent: 'Download as zip' })
  download.addEventListener('click', () => {
    download.disabled = true
    void send({ kind: 'OUTBOX_EXPORT_ZIP' }).then(() => window.close())
  })
  const dismiss = el('button', { className: 'btn-danger', textContent: 'Dismiss report' })
  dismiss.addEventListener('click', () => {
    dismiss.disabled = true
    void send({ kind: 'OUTBOX_DISMISS' }).then(() => void init())
  })
  wrap.append(download, dismiss)
  return wrap
}

function appendOutbox(data: StatusData | undefined): void {
  const section = buildOutboxSection(data)
  if (section) app.append(el('div', { className: 'divider' }), section)
}

// --- No-session screen -------------------------------------------------------

function renderNone(data?: StatusData): void {
  clear()
  app.append(el('h1', { className: 'title', textContent: 'Annotate' }))
  const start = el('button', {
    className: 'btn-primary',
    textContent: 'Start annotating this page',
  })
  start.addEventListener('click', () => void startSession(start))
  app.append(el('div', { className: 'actions' }, [start]))
  if (!data?.configured) appendConnectLink()
  appendOutbox(data)
}

/** Subtle path into the options page while Orbiter isn't configured. */
function appendConnectLink(): void {
  const link = el('button', { className: 'btn-ghost', textContent: 'Connect to Orbiter…' })
  link.addEventListener('click', () => void chrome.runtime.openOptionsPage())
  app.append(el('div', { className: 'actions' }, [link]))
}

// --- Restricted screen -------------------------------------------------------

function renderRestricted(data?: StatusData): void {
  clear()
  app.append(el('h1', { className: 'title', textContent: 'Annotate' }))
  showMessage(RESTRICTED_MSG)
  appendOutbox(data)
}

// --- Active-session screen ---------------------------------------------------

function renderActive(data: StatusData): void {
  clear()
  app.append(el('h1', { className: 'title', textContent: describeStatus(data) }))

  const annotate = el('button', { className: 'btn-primary', textContent: 'Annotate this page' })
  annotate.addEventListener('click', () => void startSession(annotate))

  const actions = el('div', { className: 'actions' }, [annotate])

  if (data.configured) {
    // Connected: Orbiter submit is the primary exit; zip export demoted.
    const submitLabel = data.projectName
      ? `📨 Send to Orbiter · ${data.projectName}`
      : '📨 Send to Orbiter'
    const submit = el('button', { className: 'btn-primary', textContent: submitLabel })
    // A queued/failed report owns the single outbox slot; a new submit would be
    // refused until it's resolved. Disable rather than let the click error out —
    // the recovery controls are in the outbox banner below.
    if (data.outbox?.present) {
      submit.disabled = true
      submit.title = 'Resolve the pending report below before submitting a new one.'
    } else {
      submit.addEventListener('click', () => void doSubmit(submit, submitLabel))
    }
    const exportBtn = el('button', { className: 'btn-ghost', textContent: 'Export zip' })
    exportBtn.addEventListener('click', () => void doExport(exportBtn))
    actions.append(submit, exportBtn)
  } else {
    const exportBtn = el('button', { className: 'btn-ghost', textContent: '📤 Export feedback' })
    exportBtn.addEventListener('click', () => void doExport(exportBtn))
    actions.append(exportBtn)
  }

  actions.append(el('div', { className: 'divider' }))
  actions.append(buildDiscard())
  app.append(actions)
  if (!data.configured) appendConnectLink()
  appendOutbox(data)
}

async function doExport(button: HTMLButtonElement): Promise<void> {
  button.disabled = true
  const res = await send({ kind: 'PUBLISH' })
  if (res.ok) {
    button.textContent = 'Exported ✓ — check Downloads'
    setTimeout(() => window.close(), 1500)
    return
  }
  button.disabled = false
  showMessage(res.error || 'Export failed.')
}

async function doSubmit(button: HTMLButtonElement, idleLabel: string): Promise<void> {
  button.disabled = true
  button.textContent = 'Submitting…'
  const res = await send({ kind: 'SUBMIT' })
  if (res.ok) {
    button.textContent = describeSubmitSuccess((res.data ?? { status: 'submitted' }) as SubmitOutcomeData)
    setTimeout(() => window.close(), 1800)
    return
  }
  button.disabled = false
  button.textContent = idleLabel
  showMessage(describeSubmitError(res.error || 'Submit failed.'))
}

/** Discard control with an inline "Really discard? Yes / No" confirm swap. */
function buildDiscard(): HTMLElement {
  const wrap = el('div')

  const discard = el('button', { className: 'btn-danger', textContent: 'Discard session' })
  discard.addEventListener('click', () => {
    wrap.replaceChildren(buildConfirm(wrap, discard))
  })
  wrap.append(discard)
  return wrap
}

function buildConfirm(wrap: HTMLElement, discard: HTMLButtonElement): HTMLElement {
  const row = el('div', { className: 'confirm-row' })
  const label = el('span', { className: 'confirm-label', textContent: 'Really discard?' })
  const yes = el('button', { className: 'btn-danger', textContent: 'Yes' })
  const no = el('button', { className: 'btn-ghost', textContent: 'No' })
  yes.addEventListener('click', () => void confirmDiscard(yes, no))
  no.addEventListener('click', () => wrap.replaceChildren(discard))
  row.append(label, yes, no)
  return row
}

async function confirmDiscard(yes: HTMLButtonElement, no: HTMLButtonElement): Promise<void> {
  yes.disabled = true
  no.disabled = true
  const res = await send({ kind: 'DISCARD' })
  if (res.ok) {
    window.close()
    return
  }
  yes.disabled = false
  no.disabled = false
  showMessage(res.error || 'Discard failed.')
}

// --- Bootstrap ---------------------------------------------------------------

async function init(): Promise<void> {
  const res = await send({ kind: 'SESSION_STATUS' })
  const state = stateFromResponse(res)
  const data = (res.ok ? res.data : {}) as StatusData
  if (state === 'active') renderActive(data)
  else if (state === 'restricted') renderRestricted(data)
  else renderNone(data)
}

void init()
