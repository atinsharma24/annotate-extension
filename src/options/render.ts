// src/options/render.ts
// Pure validation/formatting for the options page, DOM-free for unit testing;
// main.ts owns the thin DOM wiring (same split as the popup).
import { ApiError, type ProjectSummary } from '../shared/api'
import { BACKEND_NAME } from '../shared/brand'

export interface FormInputs {
  apiBaseUrl: string
  apiKey: string
}

/** Pre-flight check before hitting the network. Null = inputs look usable. */
export function validateInputs(inputs: FormInputs): string | null {
  const url = inputs.apiBaseUrl.trim()
  if (!url) return `Enter the ${BACKEND_NAME} URL.`
  if (!/^https?:\/\//.test(url)) return 'The URL must start with http:// or https://.'
  if (!inputs.apiKey.trim()) return 'Enter your API key.'
  if (!inputs.apiKey.trim().startsWith('orbiter_')) return 'API keys start with "orbiter_".'
  return null
}

/** What the form should show on open, given the saved config and the URL this
 *  build was packaged for. A saved config always wins — the packaged default
 *  only seeds a form that has never been filled in, so a user who re-pointed
 *  the extension at another Orbiter is never silently reset. */
export function initialFormState(
  saved: FormInputs | null,
  defaultBaseUrl: string,
): { apiBaseUrl: string; apiKey: string; status: string; connected: boolean } {
  if (saved) {
    return {
      apiBaseUrl: saved.apiBaseUrl,
      apiKey: saved.apiKey,
      status: 'Connected. Test the connection to refresh the available projects.',
      connected: true,
    }
  }
  if (defaultBaseUrl) {
    return {
      apiBaseUrl: defaultBaseUrl,
      apiKey: '',
      status: `Paste your ${BACKEND_NAME} API key to connect — the URL is already set for you.`,
      connected: false,
    }
  }
  return { apiBaseUrl: '', apiKey: '', status: '', connected: false }
}

export function describeConnectionError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.kind) {
      case 'auth':
        return 'API key rejected — double-check the key.'
      case 'forbidden':
        return `This key has no access to ${BACKEND_NAME} projects.`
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
