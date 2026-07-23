// src/shared/context.ts
// Pure v1.6 context helpers: environment classification from a page URL and
// error counting over a collector log. No Chrome APIs — unit-testable.
import type { EnvConfig, Environment, LogEntry } from './types'

/** True when `host` equals a configured domain or is a subdomain of one. */
function matchesList(host: string, domains: string[]): boolean {
  for (const raw of domains) {
    const d = raw.trim().toLowerCase()
    if (!d) continue
    if (host === d || host.endsWith('.' + d)) return true
  }
  return false
}

/**
 * Classify a page URL into an Environment (design: CAPTURE.md §Environments).
 * Precedence: local → configured staging → configured production → the
 * *.vercel.app preview heuristic → unknown. Local wins over config so
 * `localhost` can never be mislabeled; configured lists win over the vercel
 * heuristic so a prod app served from *.vercel.app can be pinned explicitly.
 * Unparseable URLs classify as unknown rather than throwing.
 */
export function classifyEnvironment(url: string, cfg: EnvConfig): Environment {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return 'unknown'
  }
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.localhost')
  ) {
    return 'local'
  }
  if (matchesList(host, cfg.staging)) return 'staging'
  if (matchesList(host, cfg.production)) return 'production'
  if (host.endsWith('.vercel.app')) return 'preview'
  return 'unknown'
}

/**
 * Single definition of "error count" used everywhere (manifest `error_count`,
 * the notes.md context line): every collector entry except warnings — a
 * failed request or uncaught rejection is as much "something broke" as a
 * console.error.
 */
export function countErrors(log: LogEntry[] | null | undefined): number {
  if (!log) return 0
  return log.filter((e) => e.kind !== 'console.warn').length
}
