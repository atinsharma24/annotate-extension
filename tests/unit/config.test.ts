// tests/unit/config.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { __resetChromeStore } from '../setup'
import { loadConfig, saveConfig, clearConfig, normalizeBaseUrl } from '../../src/shared/config'

const CONFIG = {
  apiBaseUrl: 'https://orbiter.example.com',
  apiKey: 'orbiter_abc123',
  projectId: 'a1b2c3d4e5f6a1b2c3d4e5f6',
  projectName: 'Client Portal',
}

describe('normalizeBaseUrl', () => {
  it('trims whitespace and trailing slashes', () => {
    expect(normalizeBaseUrl('  https://x.dev///  ')).toBe('https://x.dev')
    expect(normalizeBaseUrl('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(normalizeBaseUrl('http://localhost:3000')).toBe('http://localhost:3000')
  })
})

describe('config store', () => {
  beforeEach(() => __resetChromeStore())

  it('round-trips a saved config', async () => {
    await saveConfig(CONFIG)
    expect(await loadConfig()).toEqual(CONFIG)
  })

  it('normalizes the base URL on save', async () => {
    await saveConfig({ ...CONFIG, apiBaseUrl: 'https://orbiter.example.com/' })
    expect((await loadConfig())?.apiBaseUrl).toBe('https://orbiter.example.com')
  })

  it('returns null when nothing is saved', async () => {
    expect(await loadConfig()).toBeNull()
  })

  it('returns null for a config missing required fields', async () => {
    await chrome.storage.local.set({ config: { apiBaseUrl: 'https://x.dev', apiKey: '' } })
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
