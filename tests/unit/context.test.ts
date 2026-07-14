// tests/unit/context.test.ts
import { describe, it, expect } from 'vitest'
import { classifyEnvironment, countErrors } from '../../src/shared/context'
import type { LogEntry } from '../../src/shared/types'

const cfg = { staging: ['staging.example.com'], production: ['example.com'] }
const empty = { staging: [], production: [] }

describe('classifyEnvironment', () => {
  it('classifies localhost and loopback as local', () => {
    expect(classifyEnvironment('http://localhost:3000/app', empty)).toBe('local')
    expect(classifyEnvironment('http://127.0.0.1:8080/', empty)).toBe('local')
    expect(classifyEnvironment('http://[::1]:3000/', empty)).toBe('local')
    expect(classifyEnvironment('http://myapp.localhost/', empty)).toBe('local')
  })

  it('classifies *.vercel.app as preview', () => {
    expect(classifyEnvironment('https://myapp-git-fix-nav-team.vercel.app/x', empty)).toBe('preview')
    expect(classifyEnvironment('https://myapp-8f2k1a9.vercel.app/', empty)).toBe('preview')
  })

  it('matches configured staging/production lists by exact host or subdomain', () => {
    expect(classifyEnvironment('https://staging.example.com/page', cfg)).toBe('staging')
    expect(classifyEnvironment('https://example.com/page', cfg)).toBe('production')
    // Subdomain of a configured domain matches it too.
    expect(classifyEnvironment('https://app.example.com/page', cfg)).toBe('production')
  })

  it('configured lists win over the vercel heuristic', () => {
    const c = { staging: ['myapp.vercel.app'], production: [] }
    expect(classifyEnvironment('https://myapp.vercel.app/', c)).toBe('staging')
  })

  it('local wins over configured lists (localhost is never staging)', () => {
    const c = { staging: ['localhost'], production: [] }
    expect(classifyEnvironment('http://localhost:3000/', c)).toBe('local')
  })

  it('falls back to unknown for unmatched hosts and garbage urls', () => {
    expect(classifyEnvironment('https://other.io/', cfg)).toBe('unknown')
    expect(classifyEnvironment('not a url', cfg)).toBe('unknown')
  })

  it('is case-insensitive on hostnames and tolerates whitespace in config', () => {
    expect(classifyEnvironment('https://Staging.Example.com/', cfg)).toBe('staging')
    const c = { staging: [' staging.example.com '], production: [] }
    expect(classifyEnvironment('https://staging.example.com/', c)).toBe('staging')
  })
})

describe('countErrors', () => {
  const e = (kind: LogEntry['kind']): LogEntry => ({ ts: '2026-07-14T00:00:00Z', kind, message: 'm' })

  it('counts everything except console.warn', () => {
    const log = [e('console.error'), e('console.warn'), e('uncaught'), e('unhandledrejection'), e('network')]
    expect(countErrors(log)).toBe(4)
  })

  it('returns 0 for null or empty logs', () => {
    expect(countErrors(null)).toBe(0)
    expect(countErrors([])).toBe(0)
  })
})
