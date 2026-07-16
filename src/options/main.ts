// src/options/main.ts
// Options-page entry point: thin DOM wiring around shared/config +
// shared/api; all decision/formatting logic lives in ./render (unit-tested).
import { fetchProjects, type ProjectSummary } from '../shared/api'
import { loadConfig, saveConfig, clearConfig, normalizeBaseUrl } from '../shared/config'
import { validateInputs, describeConnectionError, describeConnected } from './render'

const baseUrlInput = document.getElementById('base-url') as HTMLInputElement
const apiKeyInput = document.getElementById('api-key') as HTMLInputElement
const testBtn = document.getElementById('test') as HTMLButtonElement
const statusLine = document.getElementById('status') as HTMLParagraphElement
const projectRow = document.getElementById('project-row') as HTMLLabelElement
const projectSelect = document.getElementById('project') as HTMLSelectElement
const saveBtn = document.getElementById('save') as HTMLButtonElement
const clearBtn = document.getElementById('clear') as HTMLButtonElement

let projects: ProjectSummary[] = []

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
    return
  }
  testBtn.disabled = true
  setStatus('Connecting…')
  try {
    const list = await fetchProjects({
      apiBaseUrl: normalizeBaseUrl(inputs.apiBaseUrl),
      apiKey: inputs.apiKey.trim(),
    })
    setStatus(describeConnected(list), list.length ? 'ok' : 'error')
    showProjects(list, selectedId)
  } catch (err) {
    setStatus(describeConnectionError(err), 'error')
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
}

async function clearAll(): Promise<void> {
  await clearConfig()
  baseUrlInput.value = ''
  apiKeyInput.value = ''
  showProjects([])
  setStatus('Settings cleared. The popup falls back to zip export.')
}

async function init(): Promise<void> {
  const config = await loadConfig()
  if (!config) return
  baseUrlInput.value = config.apiBaseUrl
  apiKeyInput.value = config.apiKey
  setStatus(`Currently filing into “${config.projectName || config.projectId}”. Test the connection to change it.`)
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
}

testBtn.addEventListener('click', () => void testConnection())
saveBtn.addEventListener('click', () => void save())
clearBtn.addEventListener('click', () => void clearAll())
baseUrlInput.addEventListener('input', invalidateOnEdit)
apiKeyInput.addEventListener('input', invalidateOnEdit)
void init()
