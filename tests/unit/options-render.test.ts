// tests/unit/options-render.test.ts
import { describe, it, expect } from 'vitest'
import {
  validateInputs,
  describeConnectionError,
  describeConnected,
  initialFormState,
} from '../../src/options/render'
import { ApiError } from '../../src/shared/api'

describe('validateInputs', () => {
  it('accepts a plausible URL + key', () => {
    expect(validateInputs({ apiBaseUrl: 'https://orbiter.dev', apiKey: 'orbiter_abc' })).toBeNull()
    expect(validateInputs({ apiBaseUrl: 'http://localhost:3000', apiKey: 'orbiter_abc' })).toBeNull()
  })

  it.each([
    [{ apiBaseUrl: '', apiKey: 'orbiter_a' }, 'Enter the Orbiter URL.'],
    [{ apiBaseUrl: 'orbiter.dev', apiKey: 'orbiter_a' }, 'The URL must start with http:// or https://.'],
    [{ apiBaseUrl: 'https://orbiter.dev', apiKey: '' }, 'Enter your API key.'],
    [{ apiBaseUrl: 'https://orbiter.dev', apiKey: 'sk-12345' }, 'API keys start with "orbiter_".'],
  ])('rejects %j', (inputs, message) => {
    expect(validateInputs(inputs)).toBe(message)
  })
})

describe('initialFormState', () => {
  const saved = { apiBaseUrl: 'https://saved.example.com', apiKey: 'orbiter_saved' }

  it('seeds the packaged default when nothing is saved', () => {
    const state = initialFormState(null, 'https://orbiter.example.com')
    expect(state.apiBaseUrl).toBe('https://orbiter.example.com')
    expect(state.apiKey).toBe('')
    expect(state.connected).toBe(false)
    expect(state.status).toContain('API key')
  })

  // The whole point of "suggestion, not override": a user who re-pointed the
  // extension at another Orbiter must not be silently reset by a packaged build.
  it('prefers a saved config over the packaged default', () => {
    const state = initialFormState(saved, 'https://orbiter.example.com')
    expect(state.apiBaseUrl).toBe('https://saved.example.com')
    expect(state.apiKey).toBe('orbiter_saved')
    expect(state.connected).toBe(true)
  })

  it('leaves the form blank when there is neither', () => {
    expect(initialFormState(null, '')).toEqual({
      apiBaseUrl: '',
      apiKey: '',
      status: '',
      connected: false,
    })
  })
})

describe('describeConnectionError', () => {
  it('maps error kinds to actionable copy', () => {
    expect(describeConnectionError(new ApiError('auth', 'x', 401))).toContain('API key rejected')
    expect(describeConnectionError(new ApiError('network', 'x'))).toContain('Could not reach')
    expect(describeConnectionError(new ApiError('rate-limited', 'x', 429))).toContain('Rate limited')
    expect(describeConnectionError(new ApiError('server', 'boom', 500))).toContain('boom')
    expect(describeConnectionError(new Error('odd'))).toContain('odd')
  })
})

describe('describeConnected', () => {
  it('summarizes the project count', () => {
    expect(describeConnected([])).toContain('no projects')
    expect(describeConnected([{ id: 'a', name: 'A' }])).toBe('Connected — 1 project available')
    expect(describeConnected([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }])).toBe(
      'Connected — 2 projects available',
    )
  })
})
