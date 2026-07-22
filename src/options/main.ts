// src/options/main.ts
// Options-page entry point: thin DOM wiring around shared/config +
// shared/api; all decision/formatting logic lives in ./render (unit-tested).
// The visual layer is token-driven (index.html + injected themeCss('root'))
// so it reads as a sibling of the popup and on-page overlay.
import { fetchProjects, type ProjectSummary } from '../shared/api'
import {
  loadConfig,
  saveConfig,
  clearConfig,
  normalizeBaseUrl,
  loadTheme,
  saveTheme,
  loadEnvironments,
  saveEnvironments,
} from '../shared/config'
import { icon, type IconName } from '../content/icons'
import { themeCss, applyDocumentTheme, type ThemePref } from '../shared/theme'
import { validateInputs, describeConnectionError, describeConnected } from './render'

// --- Theme bootstrap (single source of truth for the --an-* tokens). ---------
const themeStyle = document.createElement('style')
themeStyle.textContent = themeCss('root')
document.head.prepend(themeStyle)
applyDocumentTheme('system')

const baseUrlInput = document.getElementById('base-url') as HTMLInputElement
const apiKeyInput = document.getElementById('api-key') as HTMLInputElement
const testBtn = document.getElementById('test') as HTMLButtonElement
const statusLine = document.getElementById('status') as HTMLParagraphElement
const connState = document.getElementById('conn-state') as HTMLElement
const projectRow = document.getElementById('project-row') as HTMLLabelElement
const projectSelect = document.getElementById('project') as HTMLSelectElement
const saveBtn = document.getElementById('save') as HTMLButtonElement
const clearBtn = document.getElementById('clear') as HTMLButtonElement
const envStagingInput = document.getElementById('env-staging') as HTMLInputElement
const envProductionInput = document.getElementById('env-production') as HTMLInputElement
const envSaveBtn = document.getElementById('env-save') as HTMLButtonElement
const envStatus = document.getElementById('env-status') as HTMLParagraphElement
const themeSeg = document.getElementById('theme-seg') as HTMLElement

let projects: ProjectSummary[] = []

// --- Icon decoration ---------------------------------------------------------
/** Prepend a redrawn icon to a text button, preserving its label in a span. */
function withIcon(btn: HTMLButtonElement, name: IconName): void {
  const label = btn.textContent ?? ''
  btn.textContent = ''
  const ico = document.createElement('span')
  ico.className = 'an-ico'
  ico.setAttribute('aria-hidden', 'true')
  ico.innerHTML = icon(name, { size: 16 })
  const lbl = document.createElement('span')
  lbl.className = 'lbl'
  lbl.textContent = label
  btn.append(ico, lbl)
}

const brandMark = document.querySelector('.an-mark')
if (brandMark) brandMark.innerHTML = icon('brand', { size: 22 })
withIcon(testBtn, 'link')
withIcon(saveBtn, 'check')
withIcon(clearBtn, 'discard')
withIcon(envSaveBtn, 'check')

// --- Connection status -------------------------------------------------------
type ConnState = 'idle' | 'connecting' | 'connected' | 'error'
function setConnState(s: ConnState): void {
  connState.classList.remove('is-connecting', 'is-connected', 'is-error')
  if (s !== 'idle') connState.classList.add(`is-${s}`)
}

function setStatus(text: string, kind: 'ok' | 'error' | 'plain' = 'plain'): void {
  statusLine.textContent = text
  statusLine.className = `msg${kind === 'ok' ? ' msg-ok' : kind === 'error' ? ' msg-error' : ''}`
}

function showProjects(list: ProjectSummary[], selectedId?: string): void {
  projects = list
  projectSelect.replaceChildren(
    ...list.map((p) => {
      const option = document.createElement('option')
      option.value = p.id
      option.textContent = p.name
      option.selected = p.id === selectedId
      return option
    }),
  )
  projectRow.classList.toggle('hidden', list.length === 0)
  saveBtn.disabled = list.length === 0
}

async function testConnection(selectedId?: string): Promise<void> {
  const inputs = { apiBaseUrl: baseUrlInput.value, apiKey: apiKeyInput.value }
  const problem = validateInputs(inputs)
  if (problem) {
    setStatus(problem, 'error')
    setConnState('error')
    return
  }
  testBtn.disabled = true
  setStatus('Connecting…')
  setConnState('connecting')
  try {
    const list = await fetchProjects({
      apiBaseUrl: normalizeBaseUrl(inputs.apiBaseUrl),
      apiKey: inputs.apiKey.trim(),
    })
    setStatus(describeConnected(list), list.length ? 'ok' : 'error')
    setConnState(list.length ? 'connected' : 'error')
    showProjects(list, selectedId)
  } catch (err) {
    setStatus(describeConnectionError(err), 'error')
    setConnState('error')
    showProjects([])
  } finally {
    testBtn.disabled = false
  }
}

async function save(): Promise<void> {
  const projectId = projectSelect.value
  const project = projects.find((p) => p.id === projectId)
  if (!project) {
    setStatus('Pick a project first.', 'error')
    return
  }
  await saveConfig({
    apiBaseUrl: baseUrlInput.value,
    apiKey: apiKeyInput.value.trim(),
    projectId: project.id,
    projectName: project.name,
  })
  setStatus(`Saved — feedback will file into “${project.name}”.`, 'ok')
  setConnState('connected')
}

async function clearAll(): Promise<void> {
  await clearConfig()
  baseUrlInput.value = ''
  apiKeyInput.value = ''
  showProjects([])
  setStatus('Settings cleared. The popup falls back to zip export.')
  setConnState('idle')
}

// --- Environment domains -----------------------------------------------------
async function saveEnv(): Promise<void> {
  await saveEnvironments({ staging: envStagingInput.value, production: envProductionInput.value })
  envStatus.textContent = 'Environment domains saved.'
  envStatus.className = 'msg msg-ok'
}

// --- Theme control -----------------------------------------------------------
const themeBtns = Array.from(themeSeg.querySelectorAll<HTMLButtonElement>('button[data-theme-choice]'))
let themeMql: MediaQueryList | null = null
function onScheme(): void {
  applyDocumentTheme('system')
}
function bindThemeListener(pref: ThemePref): void {
  if (themeMql) {
    themeMql.removeEventListener?.('change', onScheme)
    themeMql = null
  }
  if (pref !== 'system') return
  try {
    themeMql = matchMedia('(prefers-color-scheme: dark)')
    themeMql.addEventListener?.('change', onScheme)
  } catch {
    themeMql = null
  }
}
function setThemeUI(pref: ThemePref): void {
  for (const b of themeBtns) b.setAttribute('aria-pressed', String(b.dataset['themeChoice'] === pref))
}
function applyTheme(pref: ThemePref): void {
  setThemeUI(pref)
  applyDocumentTheme(pref)
  bindThemeListener(pref)
}
for (const b of themeBtns) {
  b.addEventListener('click', () => {
    const pref = (b.dataset['themeChoice'] ?? 'system') as ThemePref
    void saveTheme(pref)
    applyTheme(pref)
  })
}

// --- Bootstrap ---------------------------------------------------------------
async function init(): Promise<void> {
  applyTheme(await loadTheme())

  const env = await loadEnvironments()
  envStagingInput.value = env.staging
  envProductionInput.value = env.production

  const config = await loadConfig()
  if (!config) return
  baseUrlInput.value = config.apiBaseUrl
  apiKeyInput.value = config.apiKey
  setStatus(`Currently filing into “${config.projectName || config.projectId}”. Test the connection to change it.`)
  setConnState('connected')
  // Re-validate silently so the project picker comes back populated.
  void testConnection(config.projectId)
}

// Editing the URL or key invalidates a project list fetched under the old
// credentials — otherwise Save could persist new creds against a projectId that
// doesn't exist under them (submit would then 403/404). Force a re-test.
function invalidateOnEdit(): void {
  if (projects.length === 0) return
  showProjects([])
  setStatus('Connection details changed — test the connection again.')
  setConnState('idle')
}

testBtn.addEventListener('click', () => void testConnection())
saveBtn.addEventListener('click', () => void save())
clearBtn.addEventListener('click', () => void clearAll())
envSaveBtn.addEventListener('click', () => void saveEnv())
baseUrlInput.addEventListener('input', invalidateOnEdit)
apiKeyInput.addEventListener('input', invalidateOnEdit)
void init()
