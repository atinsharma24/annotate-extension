// src/shared/config.ts
// Orbiter connection settings, entered once on the options page and read by
// the background submit flow. Stored in chrome.storage.local (never sync —
// the API key is a secret and must not leave this profile).
import type { ThemePref } from './theme'

export interface OrbiterConfig {
  apiBaseUrl: string
  apiKey: string
}

const KEY = 'config'
const THEME_KEY = 'theme'
const ENV_KEY = 'environments'

/** Trim and drop trailing slashes so path-joining is always `base + '/api/...'`. */
export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

/**
 * The Orbiter this build was packaged for, or '' when it was built outside
 * Orbiter's packaging step. Only ever a *suggestion* — it seeds the empty
 * options form so a downloaded extension needs nothing but an API key. A saved
 * config always wins, so re-pointing the extension at a different Orbiter
 * survives.
 *
 * Guarded with `typeof` because the Vite `define` is absent under vitest (and
 * in any other non-Vite consumer), where a bare reference would throw.
 */
export function getDefaultBaseUrl(): string {
  if (typeof __DEFAULT_ORBITER_URL__ !== 'string') return ''
  return normalizeBaseUrl(__DEFAULT_ORBITER_URL__)
}

/**
 * Load the saved config, or null when absent or structurally unusable (either
 * required credential field missing/empty). Null means "not connected" — the
 * popup falls back to the zip-download flow. The destination project is no
 * longer part of config — it is picked per-send in the popup — so a legacy
 * config that still carries `projectId`/`projectName` loads fine (extra keys
 * are ignored): a no-op migration.
 */
export async function loadConfig(): Promise<OrbiterConfig | null> {
  const { [KEY]: raw } = await chrome.storage.local.get(KEY)
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  if (typeof c.apiBaseUrl !== 'string' || typeof c.apiKey !== 'string') return null
  const apiBaseUrl = normalizeBaseUrl(c.apiBaseUrl)
  if (!apiBaseUrl || !c.apiKey) return null
  return { apiBaseUrl, apiKey: c.apiKey }
}

export async function saveConfig(config: OrbiterConfig): Promise<void> {
  await chrome.storage.local.set({
    [KEY]: { apiBaseUrl: normalizeBaseUrl(config.apiBaseUrl), apiKey: config.apiKey },
  })
}

export async function clearConfig(): Promise<void> {
  await chrome.storage.local.remove(KEY)
}

// --- Theme preference (system|light|dark) -----------------------------------
// A UI-only setting; stored separately from the (credential) config so clearing
// the Orbiter connection never resets the user's theme. Defaults to 'system'.

/** Load the saved theme preference, defaulting to 'system'. Never throws. */
export async function loadTheme(): Promise<ThemePref> {
  try {
    const { [THEME_KEY]: v } = await chrome.storage.local.get(THEME_KEY)
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
  } catch {
    return 'system'
  }
}

export async function saveTheme(pref: ThemePref): Promise<void> {
  await chrome.storage.local.set({ [THEME_KEY]: pref })
}

// --- Environment domains (staging / production) ------------------------------
// Optional hints that let Orbiter classify where a submission came from. Stored
// separately from the credential config so they persist across a reconnect, and
// shipped ahead of the v1.6 collector that will consume them (see SHIP_PLAN).

export interface EnvironmentDomains {
  staging: string
  production: string
}

const EMPTY_ENVIRONMENTS: EnvironmentDomains = { staging: '', production: '' }

/** Load saved environment domains, defaulting to empty strings. Never throws. */
export async function loadEnvironments(): Promise<EnvironmentDomains> {
  try {
    const { [ENV_KEY]: raw } = await chrome.storage.local.get(ENV_KEY)
    if (typeof raw !== 'object' || raw === null) return { ...EMPTY_ENVIRONMENTS }
    const e = raw as Record<string, unknown>
    return {
      staging: typeof e.staging === 'string' ? e.staging : '',
      production: typeof e.production === 'string' ? e.production : '',
    }
  } catch {
    return { ...EMPTY_ENVIRONMENTS }
  }
}

export async function saveEnvironments(env: EnvironmentDomains): Promise<void> {
  await chrome.storage.local.set({
    [ENV_KEY]: { staging: env.staging.trim(), production: env.production.trim() },
  })
}
