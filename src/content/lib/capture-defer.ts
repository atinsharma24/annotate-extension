// Pure decision helper for the auto-snapshot's "never capture mid-note" rule.
//
// WHY THIS EXISTS: taking a snapshot hides the extension's own chrome for the
// whole screenshot round-trip (HIDE_CHROME → captureVisibleTab → SHOW_CHROME,
// realistically 60-400ms). The note editor lives in that hidden set. Because the
// pin→note cadence opens an editor on EVERY fresh pin while the same pin arms
// the 1500ms auto-capture, the pin-armed capture always landed squarely on top
// of the editor the user was reading or typing into — it blinked out and back,
// which is exactly what "the UI reloads after selecting an element" was.
//
// So: while an editor is open we defer the capture instead of taking it. The
// deferral is NOT unbounded — an editor left open must not leave a page
// permanently un-snapshotted (auto-snapshot exists precisely to kill the
// "forgot to capture" foot-gun), so past `maxDeferMs` we capture anyway and
// accept the brief hide.
//
// Extracted as a pure function because the debouncer callback it serves lives
// inside content/index.ts's `main()`, which is assembly-only and not unit
// testable. Same pattern as lib/debounce.ts and lib/undo-stack.ts.

export interface CaptureDecision {
  /** True → skip this tick and re-arm; false → take the snapshot now. */
  defer: boolean
  /**
   * Deferral-streak start to carry into the next tick. Null whenever we are not
   * deferring, so a later editor session starts its own fresh 30s budget rather
   * than inheriting an expired one.
   */
  since: number | null
}

/**
 * Decide whether the auto-capture should fire on this tick.
 *
 * @param isEditing   whether a note editor is currently open (TextController.isEditing)
 * @param deferSince  when the current deferral streak began, or null if none
 * @param now         current epoch ms
 * @param maxDeferMs  safety cap — capture anyway once a streak exceeds this
 */
export function decideAutoCapture(
  isEditing: boolean,
  deferSince: number | null,
  now: number,
  maxDeferMs: number,
): CaptureDecision {
  // Nothing open → capture now, and clear any streak so the next one starts fresh.
  if (!isEditing) return { defer: false, since: null }

  const since = deferSince ?? now
  // Safety valve: the editor has been open too long — take the shot regardless
  // (hideEditor still keeps the half-typed note out of the PNG) and reset, so a
  // still-open editor doesn't re-trigger the cap on every subsequent tick.
  if (now - since >= maxDeferMs) return { defer: false, since: null }

  return { defer: true, since }
}
