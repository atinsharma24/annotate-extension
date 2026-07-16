// src/shared/config.ts
// Orbiter connection settings, entered once on the options page and read by
// the background submit flow. Stored in chrome.storage.local (never sync —
// the API key is a secret and must not leave this profile).
export interface OrbiterConfig {
  apiBaseUrl: string
  apiKey: string
  projectId: string
  projectName: string
}

const KEY = 'config'

/** Trim and drop trailing slashes so path-joining is always `base + '/api/...'`. */
export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

/**
 * Load the saved config, or null when absent or structurally unusable (any of
 * the three required fields missing/empty). Null means "not connected" — the
 * popup falls back to the zip-download flow.
 */
export async function loadConfig(): Promise<OrbiterConfig | null> {
  const { [KEY]: raw } = await chrome.storage.local.get(KEY)
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  if (typeof c.apiBaseUrl !== 'string' || typeof c.apiKey !== 'string' || typeof c.projectId !== 'string') return null
  const apiBaseUrl = normalizeBaseUrl(c.apiBaseUrl)
  if (!apiBaseUrl || !c.apiKey || !c.projectId) return null
  return {
    apiBaseUrl,
    apiKey: c.apiKey,
    projectId: c.projectId,
    projectName: typeof c.projectName === 'string' ? c.projectName : '',
  }
}

export async function saveConfig(config: OrbiterConfig): Promise<void> {
  await chrome.storage.local.set({
    [KEY]: { ...config, apiBaseUrl: normalizeBaseUrl(config.apiBaseUrl) },
  })
}

export async function clearConfig(): Promise<void> {
  await chrome.storage.local.remove(KEY)
}
