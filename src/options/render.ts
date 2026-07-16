// src/options/render.ts
// Pure validation/formatting for the options page, DOM-free for unit testing;
// main.ts owns the thin DOM wiring (same split as the popup).
import { ApiError, type ProjectSummary } from '../shared/api'

export interface FormInputs {
  apiBaseUrl: string
  apiKey: string
}

/** Pre-flight check before hitting the network. Null = inputs look usable. */
export function validateInputs(inputs: FormInputs): string | null {
  const url = inputs.apiBaseUrl.trim()
  if (!url) return 'Enter the Orbiter URL.'
  if (!/^https?:\/\//.test(url)) return 'The URL must start with http:// or https://.'
  if (!inputs.apiKey.trim()) return 'Enter your API key.'
  if (!inputs.apiKey.trim().startsWith('orbiter_')) return 'API keys start with "orbiter_".'
  return null
}

export function describeConnectionError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.kind) {
      case 'auth':
        return 'API key rejected — double-check the key.'
      case 'forbidden':
        return 'This key has no access to Orbiter projects.'
      case 'network':
        return 'Could not reach that URL — check the address and your connection.'
      case 'rate-limited':
        return 'Rate limited — try again in a minute.'
      default:
        return `Connection failed: ${err.message}`
    }
  }
  return `Connection failed: ${String(err)}`
}

export function describeConnected(projects: ProjectSummary[]): string {
  if (projects.length === 0) return 'Connected, but no projects are shared with this account.'
  const label = projects.length === 1 ? '1 project' : `${projects.length} projects`
  return `Connected — ${label} available`
}
