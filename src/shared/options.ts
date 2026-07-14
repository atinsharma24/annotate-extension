// src/shared/options.ts
// Persistence for the extension options: staging/production hostname lists
// used by environment classification (shared/context.ts). Stored under their
// own chrome.storage.local key so session writes never race them.
import type { EnvConfig } from './types'

const KEY = 'env_config'

const DEFAULTS: EnvConfig = { staging: [], production: [] }

function sanitizeList(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((d): d is string => typeof d === 'string')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
}

export async function loadEnvConfig(): Promise<EnvConfig> {
  const { [KEY]: cfg } = await chrome.storage.local.get(KEY)
  if (typeof cfg !== 'object' || cfg === null) return { ...DEFAULTS }
  const c = cfg as Record<string, unknown>
  return { staging: sanitizeList(c.staging), production: sanitizeList(c.production) }
}

export async function saveEnvConfig(cfg: EnvConfig): Promise<void> {
  await chrome.storage.local.set({
    [KEY]: { staging: sanitizeList(cfg.staging), production: sanitizeList(cfg.production) },
  })
}
