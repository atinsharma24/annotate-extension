// tests/unit/config.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { __resetChromeStore } from '../setup'
import {
  loadConfig,
  saveConfig,
  clearConfig,
  normalizeBaseUrl,
  getDefaultBaseUrl,
} from '../../src/shared/config'

// Credentials only — the destination project is now picked per-send in the popup.
const CONFIG = {
  apiBaseUrl: 'https://orbiter.example.com',
  apiKey: 'orbiter_abc123',
}

describe('normalizeBaseUrl', () => {
  it('trims whitespace and trailing slashes', () => {
    expect(normalizeBaseUrl('  https://x.dev///  ')).toBe('https://x.dev')
    expect(normalizeBaseUrl('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(normalizeBaseUrl('http://localhost:3000')).toBe('http://localhost:3000')
  })
})

describe('getDefaultBaseUrl', () => {
  // Vite's `define` does not exist under vitest, so a bare reference to the
  // global would throw. The guard must degrade to '' instead.
  it('returns empty when the build-time define is absent', () => {
    expect(getDefaultBaseUrl()).toBe('')
  })

  it('normalizes an injected value', () => {
    const g = globalThis as Record<string, unknown>
    g.__DEFAULT_ORBITER_URL__ = 'https://orbiter.example.com/'
    try {
      expect(getDefaultBaseUrl()).toBe('https://orbiter.example.com')
    } finally {
      delete g.__DEFAULT_ORBITER_URL__
    }
  })
})

describe('config store', () => {
  beforeEach(() => __resetChromeStore())

  it('round-trips a creds-only config (no project)', async () => {
    await saveConfig(CONFIG)
    expect(await loadConfig()).toEqual(CONFIG)
  })

  it('persists credentials only, dropping any extra keys passed in', async () => {
    // Even if a caller hands over a legacy-shaped object, only creds are stored.
    await saveConfig({ ...CONFIG, projectId: 'x', projectName: 'y' } as typeof CONFIG)
    const { config } = await chrome.storage.local.get('config')
    expect(config).toEqual(CONFIG)
    expect((config as Record<string, unknown>).projectId).toBeUndefined()
  })

  it('loads a legacy config that still carries projectId/projectName (no-op migration)', async () => {
    await chrome.storage.local.set({
      config: { ...CONFIG, projectId: 'a1b2c3d4e5f6a1b2c3d4e5f6', projectName: 'Client Portal' },
    })
    // Extra keys are ignored; creds load fine.
    expect(await loadConfig()).toEqual(CONFIG)
  })

  it('normalizes the base URL on save', async () => {
    await saveConfig({ ...CONFIG, apiBaseUrl: 'https://orbiter.example.com/' })
    expect((await loadConfig())?.apiBaseUrl).toBe('https://orbiter.example.com')
  })

  it('returns null when nothing is saved', async () => {
    expect(await loadConfig()).toBeNull()
  })

  it('returns null for a config missing required credential fields', async () => {
    await chrome.storage.local.set({ config: { apiBaseUrl: 'https://x.dev', apiKey: '' } })
    expect(await loadConfig()).toBeNull()
    await chrome.storage.local.set({ config: { apiKey: 'orbiter_x' } })
    expect(await loadConfig()).toBeNull()
    await chrome.storage.local.set({ config: 'garbage' })
    expect(await loadConfig()).toBeNull()
  })

  it('clearConfig removes the stored value', async () => {
    await saveConfig(CONFIG)
    await clearConfig()
    expect(await loadConfig()).toBeNull()
  })
})
