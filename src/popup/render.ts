// src/popup/render.ts
// Pure decision/formatting logic for the action popup. Kept framework-free and
// DOM-free so it can be unit-tested in isolation; main.ts owns the (thin) DOM
// wiring that calls into these.
import type { MsgResponse } from '../shared/types'

/** Shape of the SESSION_STATUS response payload (see background handleSessionStatus). */
export interface StatusData {
  active: boolean
  pageCount?: number
  annotationCounts?: { elements: number; drawings: number; notes: number }
}

/** Which screen the popup should show. */
export type PopupState = 'none' | 'active' | 'restricted'

/** Total annotations across all pages = elements + drawings + notes. */
export function countAnnotations(data: StatusData): number {
  const c = data.annotationCounts ?? { elements: 0, drawings: 0, notes: 0 }
  return c.elements + c.drawings + c.notes
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** One-line summary for the active-session header. */
export function describeStatus(data: StatusData): string {
  const pages = data.pageCount ?? 0
  const annotations = countAnnotations(data)
  return `Session active — ${plural(pages, 'page')} · ${plural(annotations, 'annotation')}`
}

/**
 * Decide the popup screen from a message response. Handles both SESSION_STATUS
 * (ok → active/none) and a START_SESSION failure (error 'restricted'). Any other
 * error resolves to 'none' so the user can still attempt to start.
 */
export function stateFromResponse(res: MsgResponse): PopupState {
  if (res.ok) {
    const data = res.data as StatusData | undefined
    return data?.active ? 'active' : 'none'
  }
  return res.error === 'restricted' ? 'restricted' : 'none'
}
