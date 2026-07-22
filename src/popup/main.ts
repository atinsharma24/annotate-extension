// src/popup/main.ts
// Action-popup entry point: the single way to start/resume, export, or discard a
// session now that the manifest has a default_popup. Kept intentionally thin —
// all decision/formatting logic lives in ./render (unit-tested); this file is
// just DOM wiring and message round-trips. The visual layer is token-driven
// (see index.html + the injected themeCss('root') block) so it reads as a
// sibling of the on-page overlay.
import type { Msg, MsgResponse } from '../shared/types'
import { icon, type IconName } from '../content/icons'
import { themeCss, applyDocumentTheme } from '../shared/theme'
import { loadTheme } from '../shared/config'
import {
  stateFromResponse,
  describeOutbox,
  describeSubmitSuccess,
  describeSubmitError,
  type StatusData,
  type SubmitOutcomeData,
} from './render'

const RESTRICTED_MSG = "Can't annotate this page (browser pages are blocked)."

// --- Theme bootstrap ---------------------------------------------------------
// Inject the shared --an-* token block (light + dark) as the single source of
// truth, then resolve data-theme. Seed synchronously to avoid a flash, then
// refine from the saved preference once storage resolves.
const themeStyle = document.createElement('style')
themeStyle.textContent = themeCss('root')
document.head.prepend(themeStyle)
applyDocumentTheme('system')
void loadTheme().then(applyDocumentTheme)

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

/** A button carrying a leading redrawn icon + a `.lbl` text span (so transient
 *  label swaps via setLabel keep the icon). */
function iconBtn(className: string, name: IconName, label: string): HTMLButtonElement {
  const btn = el('button', { className })
  const ico = el('span', { className: 'an-ico' })
  ico.setAttribute('aria-hidden', 'true')
  ico.innerHTML = icon(name, { size: 16 })
  btn.append(ico, el('span', { className: 'lbl', textContent: label }))
  return btn
}

/** Swap a button's visible label without discarding its leading icon. */
function setLabel(btn: HTMLButtonElement, text: string): void {
  const lbl = btn.querySelector<HTMLElement>('.lbl')
  if (lbl) lbl.textContent = text
  else btn.textContent = text
}

/** Show a success state on a button: swap its leading icon to the redrawn check
 *  and set the label — no ✓ dingbat (§3 retires all emoji). */
function markSuccess(btn: HTMLButtonElement, text: string): void {
  const ico = btn.querySelector<HTMLElement>('.an-ico')
  if (ico) ico.innerHTML = icon('check', { size: 16 })
  setLabel(btn, text)
}

function clear(): void {
  app.replaceChildren()
}

/** Brand header: the gradient mark + "Annotate" wordmark, with an optional
 *  session-summary subtitle. */
function header(subtitle?: string): HTMLElement {
  const head = el('div', { className: 'an-head' })
  const mark = el('div', { className: 'an-mark' })
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = icon('brand', { size: 18 })
  const col = el('div')
  col.append(el('div', { className: 'an-wordmark', textContent: 'Annotate' }))
  if (subtitle) col.append(el('div', { className: 'an-sub', textContent: subtitle }))
  head.append(mark, col)
  return head
}

/** Discrete, bolded per-type counts for the active session (§5 E3 stat row). */
function statRow(data: StatusData): HTMLElement {
  const c = data.annotationCounts ?? { elements: 0, drawings: 0, notes: 0 }
  const pages = data.pageCount ?? 0
  const stat = (n: number, singular: string): HTMLElement =>
    el('span', {}, [el('b', { textContent: String(n) }), ` ${singular}${n === 1 ? '' : 's'}`])
  return el('div', { className: 'an-stat' }, [
    stat(c.elements, 'pin'),
    stat(c.notes, 'note'),
    stat(c.drawings, 'drawing'),
    stat(pages, 'page'),
  ])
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

// --- Queued/dead Orbiter report alert -----------------------------------------

function buildOutboxSection(data: StatusData | undefined): HTMLElement | null {
  const outbox = data?.outbox
  const text = describeOutbox(outbox, Date.now())
  if (!text || !outbox) return null

  const dead = outbox.state === 'dead'
  const alert = el('div', { className: `an-alert${dead ? ' is-dead' : ''}` })
  alert.setAttribute('role', dead ? 'alert' : 'status')

  const head = el('div', { className: 'an-alert-head' })
  const ico = el('span', { className: 'an-ico' })
  ico.setAttribute('aria-hidden', 'true')
  ico.innerHTML = icon(dead ? 'warning' : 'clock', { size: 15 })
  head.append(ico, el('span', { textContent: text }))

  // Recovery controls for BOTH states: a queued report auto-retries but the
  // user still needs an escape hatch (salvage it as a zip, or drop it so a new
  // session can be submitted); a dead report has exhausted its retries.
  const download = iconBtn('btn-ghost', 'download', 'Download as zip')
  download.addEventListener('click', () => {
    download.disabled = true
    void send({ kind: 'OUTBOX_EXPORT_ZIP' }).then(() => window.close())
  })
  const dismiss = iconBtn('btn-danger', 'x', 'Dismiss report')
  dismiss.addEventListener('click', () => {
    dismiss.disabled = true
    void send({ kind: 'OUTBOX_DISMISS' }).then(() => void init())
  })
  const acts = el('div', { className: 'an-alert-actions' }, [download, dismiss])
  alert.append(head, acts)
  return alert
}

function appendOutbox(data: StatusData | undefined): void {
  const section = buildOutboxSection(data)
  if (section) app.append(section)
}

// --- No-session screen -------------------------------------------------------

function renderNone(data?: StatusData): void {
  clear()
  app.append(header('Turn a click into a ticket.'))
  const start = iconBtn('btn-primary', 'draw', 'Start annotating this page')
  start.addEventListener('click', () => void startSession(start))
  app.append(el('div', { className: 'actions' }, [start]))
  if (!data?.configured) appendConnectLink()
  appendOutbox(data)
}

/** Subtle path into the options page while Orbiter isn't configured. */
function appendConnectLink(): void {
  const link = iconBtn('btn-ghost', 'link', 'Connect to Orbiter…')
  link.addEventListener('click', () => void chrome.runtime.openOptionsPage())
  app.append(el('div', { className: 'actions' }, [link]))
}

// --- Restricted screen -------------------------------------------------------

function renderRestricted(data?: StatusData): void {
  clear()
  app.append(header())
  showMessage(RESTRICTED_MSG)
  appendOutbox(data)
}

// --- Active-session screen ---------------------------------------------------

function renderActive(data: StatusData): void {
  clear()
  app.append(header())
  app.append(statRow(data))

  // One gradient primary per state (§5 E3 / principle 2): connected → "Send to
  // Orbiter" is the primary and re-annotating is a ghost; unconnected → the
  // annotate CTA is itself the primary.
  const annotate = iconBtn(data.configured ? 'btn-ghost' : 'btn-primary', 'draw', 'Annotate this page')
  annotate.addEventListener('click', () => void startSession(annotate))

  const actions = el('div', { className: 'actions' }, [annotate])

  if (data.configured) {
    // Connected: Orbiter submit is the primary exit; zip export demoted.
    const submitLabel = data.projectName
      ? `Send to Orbiter · ${data.projectName}`
      : 'Send to Orbiter'
    const submit = iconBtn('btn-primary', 'send', submitLabel)
    // A queued/failed report owns the single outbox slot; a new submit would be
    // refused until it's resolved. Disable rather than let the click error out —
    // the recovery controls are in the outbox alert below.
    if (data.outbox?.present) {
      submit.disabled = true
      submit.title = 'Resolve the pending report below before submitting a new one.'
    } else {
      submit.addEventListener('click', () => void doSubmit(submit, submitLabel))
    }
    const exportBtn = iconBtn('btn-ghost', 'download', 'Export zip')
    exportBtn.addEventListener('click', () => void doExport(exportBtn))
    actions.append(submit, exportBtn)
  } else {
    const exportBtn = iconBtn('btn-ghost', 'download', 'Export feedback')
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
    markSuccess(button, 'Exported — check Downloads')
    setTimeout(() => window.close(), 1500)
    return
  }
  button.disabled = false
  showMessage(res.error || 'Export failed.')
}

async function doSubmit(button: HTMLButtonElement, idleLabel: string): Promise<void> {
  button.disabled = true
  setLabel(button, 'Submitting…')
  const res = await send({ kind: 'SUBMIT' })
  if (res.ok) {
    markSuccess(button, describeSubmitSuccess((res.data ?? { status: 'submitted' }) as SubmitOutcomeData))
    setTimeout(() => window.close(), 1800)
    return
  }
  button.disabled = false
  setLabel(button, idleLabel)
  showMessage(describeSubmitError(res.error || 'Submit failed.'))
}

/** Discard control with an inline "Really discard? Yes / No" confirm swap. */
function buildDiscard(): HTMLElement {
  const wrap = el('div')

  const discard = iconBtn('btn-danger', 'discard', 'Discard session')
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
