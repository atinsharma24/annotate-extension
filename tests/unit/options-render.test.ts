// tests/unit/options-render.test.ts
import { describe, it, expect } from 'vitest'
import { validateInputs, describeConnectionError, describeConnected } from '../../src/options/render'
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
