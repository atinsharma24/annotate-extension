// src/popup/main.ts
// Action-popup entry point: the single way to start/resume, export, or discard a
// session now that the manifest has a default_popup. Kept intentionally thin —
// all decision/formatting logic lives in ./render (unit-tested); this file is
// just DOM wiring and message round-trips. The visual layer is token-driven
// (see index.html + the injected themeCss('root') block) so it reads as a
// sibling of the on-page overlay.
import type { Msg, MsgResponse } from '../shared/types'
import type { ProjectSummary } from '../shared/api'
import { icon, type IconName } from '../content/icons'
import { themeCss, watchDocumentTheme } from '../shared/theme'
import { loadTheme } from '../shared/config'
import { BACKEND_NAME } from '../shared/brand'
import {
  stateFromResponse,
  describeOutbox,
  describeSubmitSuccess,
  describeSubmitError,
  canSubmit,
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
let unwatchTheme = watchDocumentTheme('system')
void loadTheme().then((pref) => {
  unwatchTheme()
  unwatchTheme = watchDocumentTheme(pref)
})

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

/** Show a non-committal PENDING state on a button: swap its leading icon to the
 *  clock line-icon — deliberately NOT the success check, because a queued report
 *  has not reached Orbiter yet (the server was unreachable and it now sits in the
 *  retry outbox). Conflating the two icons is what made a failed send read as a
 *  confirmed one. */
function markPending(btn: HTMLButtonElement, text: string): void {
  const ico = btn.querySelector<HTMLElement>('.an-ico')
  if (ico) ico.innerHTML = icon('clock', { size: 16 })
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

// --- Per-send project picker --------------------------------------------------
// A submission requires an EXPLICIT project pick — there is no silent default.
// The <select> is token-styled (.an-project in index.html) to match the options
// page. It fetches the projects this key can file into on mount; `onPick` fires
// with the chosen id ('' for the placeholder / loading / empty / error states)
// so the caller can gate its Send button.

interface ProjectPicker {
  select: HTMLSelectElement
  /** Re-fetch the list (e.g. after a 403 — access may have changed). */
  refresh: () => void
}

function placeholderOption(text: string): HTMLOptionElement {
  const o = el('option', { value: '', textContent: text, disabled: true })
  o.selected = true
  return o
}

function populateProjectSelect(select: HTMLSelectElement, onPick: (projectId: string) => void): void {
  select.replaceChildren(placeholderOption('Loading projects…'))
  select.disabled = true
  onPick('')
  void send({ kind: 'FETCH_PROJECTS' }).then((res) => {
    if (!res.ok) {
      select.replaceChildren(placeholderOption("Couldn't load projects — export as zip"))
      select.disabled = true
      onPick('')
      return
    }
    const projects = (res.data ?? []) as ProjectSummary[]
    if (projects.length === 0) {
      select.replaceChildren(placeholderOption('No projects available — export as zip'))
      select.disabled = true
      onPick('')
      return
    }
    select.replaceChildren(
      placeholderOption('Select a project…'),
      ...projects.map((p) => el('option', { value: p.id, textContent: p.name })),
    )
    select.disabled = false
    onPick('') // still no explicit pick — Send stays disabled until the user chooses
  }).catch(() => {
    // chrome.runtime.sendMessage REJECTS (not resolves ok:false) when the SW is
    // mid-cycle ("receiving end does not exist"); don't leave the picker wedged
    // on 'Loading…' — fall back to the export-zip guidance, Send stays disabled.
    select.replaceChildren(placeholderOption("Couldn't load projects — export as zip"))
    select.disabled = true
    onPick('')
  })
}

function buildProjectPicker(onPick: (projectId: string) => void): ProjectPicker {
  const select = el('select', { className: 'an-project' })
  select.setAttribute('aria-label', 'Destination project')
  select.addEventListener('change', () => onPick(select.value))
  const refresh = (): void => populateProjectSelect(select, onPick)
  refresh()
  return { select, refresh }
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

  // Change project & retry: recover a stuck report into a DIFFERENT project (the
  // outbox equivalent of an inbox reassignment) — the common fix when the death
  // was a lost-access 403. Requires an explicit pick, same as a fresh send.
  const change = iconBtn('btn-ghost', 'send', 'Change project & retry')
  change.disabled = true
  let changeId = ''
  const picker = buildProjectPicker((pid) => {
    changeId = pid
    change.disabled = !canSubmit(pid)
  })
  change.addEventListener('click', () => {
    change.disabled = true
    void send({ kind: 'OUTBOX_RETRY', projectId: changeId }).then(() => void init())
  })
  const changeRow = el('div', { className: 'an-alert-change' }, [picker.select, change])

  alert.append(head, acts, changeRow)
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
  const link = iconBtn('btn-ghost', 'link', `Connect to ${BACKEND_NAME}…`)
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
    const submit = iconBtn('btn-primary', 'send', `Send to ${BACKEND_NAME}`)
    if (data.outbox?.present) {
      // A queued/failed report owns the single outbox slot; a new submit would
      // be refused until it's resolved. Disable rather than let the click error
      // out — the recovery controls (incl. change-project) are in the outbox
      // alert below, so no picker is needed here.
      submit.disabled = true
      submit.title = 'Resolve the pending report below before submitting a new one.'
    } else {
      // Per-send picker between the stat row and the actions. Send stays disabled
      // until the user makes an EXPLICIT pick — there is no silent default.
      submit.disabled = true
      let projectId = ''
      const picker = buildProjectPicker((pid) => {
        projectId = pid
        submit.disabled = !canSubmit(pid)
      })
      app.append(picker.select)
      submit.addEventListener('click', () => void doSubmit(submit, () => projectId, picker.refresh))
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

async function doSubmit(
  button: HTMLButtonElement,
  getProjectId: () => string,
  refreshPicker: () => void,
): Promise<void> {
  const projectId = getProjectId()
  if (!canSubmit(projectId)) return // guarded by the disabled button, belt-and-braces
  button.disabled = true
  setLabel(button, 'Submitting…')

  let res: MsgResponse
  try {
    res = await send({ kind: 'SUBMIT', projectId })
  } catch {
    // chrome.runtime.sendMessage REJECTS (not resolves ok:false) when the service
    // worker was evicted mid-cycle ("receiving end does not exist"). Without this
    // catch the button is stranded on "Submitting…" forever with nothing posted.
    // A round-trip that never completed leaves the live session untouched, so
    // re-enable Send and let the user retry.
    setLabel(button, `Send to ${BACKEND_NAME}`)
    button.disabled = false
    showMessage('Lost contact with the extension — please click Send again.')
    return
  }

  if (res.ok) {
    const outcome = (res.data ?? { status: 'submitted' }) as SubmitOutcomeData
    if (outcome.status === 'queued') {
      // A queued report is NOT a confirmed submit: Orbiter was unreachable and the
      // report is now in the retry outbox. Mark it with the clock icon (never the
      // success check) and DO NOT auto-close — auto-closing on a green check is
      // exactly what made a failed send indistinguishable from a real one. The
      // popup stays open showing the honest queued state; reopening surfaces the
      // full recovery controls (download zip / change project / dismiss).
      markPending(button, describeSubmitSuccess(outcome))
      showMessage(
        `${BACKEND_NAME} was unreachable — your report is queued and will retry automatically. Reopen this popup to download it or change project.`,
        'ok',
      )
      return
    }
    markSuccess(button, describeSubmitSuccess(outcome))
    setTimeout(() => window.close(), 1800)
    return
  }
  setLabel(button, `Send to ${BACKEND_NAME}`)
  const err = res.error || 'Submit failed.'
  showMessage(describeSubmitError(err))
  if (err.startsWith('forbidden:')) {
    // Access changed in the list→submit race: reload the picker inline and force
    // a fresh pick (Send re-enables via the picker's change handler) — no Options
    // round-trip, session intact.
    button.disabled = true
    refreshPicker()
  } else {
    // Same-project retry is futile for the other non-retryable kinds (too-large /
    // validation / conflict) — leave Send enabled but point at Export zip via the
    // surfaced message.
    button.disabled = false
  }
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
