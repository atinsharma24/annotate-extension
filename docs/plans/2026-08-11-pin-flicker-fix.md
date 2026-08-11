# 2026-08-11 — "Pin Elements" UI flicker: root cause and fix

> Reported symptom: *"When I select page elements using Pin Elements, the whole
> extension UI fluctuates and kind of reloads for a blip after selecting each
> element."* Then, after a first partial fix: *"It still fluctuates though less —
> the floating text window after selecting the element vanishes for a few
> milliseconds then comes back."*

This took two rounds. Round 1 fixed a real bug but only a *symptom*; the second
report is what exposed the actual mechanism. Both are recorded here, including
what round 1 got wrong, so the reasoning survives.

## TL;DR

The silent auto-snapshot hides the extension's own chrome for the duration of a
screenshot. Because the pin→note cadence opens a note editor on **every** fresh
pin, and the same pin arms the 1500 ms auto-capture, that capture always landed
on top of the editor the user was looking at. The editor was genuinely unpainted
for the whole capture round-trip.

**The fix is not to make the hide prettier — it is to not capture at that moment
at all.** The auto-capture now defers while a note editor is open.

## Round 1 (partial) — `display` → `visibility`

`overlay.hideChrome()/showChrome()` and `TextController.hideEditor()/showEditor()`
toggled `style.display`. Toggling an element out of `display:none` **restarts any
CSS animation still declared on it**, and both `.annotate-toolbar`
(`annotate-rise`) and `.annotate-note-editor` (`annotate-pop`) carry a one-shot
entrance animation. So every auto-save replayed both entrances — which is
precisely why it read as "the UI reloaded" rather than "something blinked".

Switching to `visibility` removed the replay (verified in-browser via CDP's
Animation domain: `display` toggling re-fires `animationStarted`, `visibility`
does not). That was a genuine fix and is kept.

**What round 1 got wrong:**

1. It was documented as also *preserving focus*. It does not. Per the HTML
   focus-fixup rule an element that stops being rendered stops being a focusable
   area, and Chrome applies that to `visibility:hidden` just as to
   `display:none`. The caret was still being dropped.
2. It introduced a regression — see Cause 2.
3. Most importantly, it never removed the hide/show **gap** itself. No CSS
   property choice can: the element is deliberately not painted while the
   screenshot is taken.

## Root causes (round 2)

### Cause 1 (primary) — the auto-capture fires while the note editor is open

`addPinned` in `content/index.ts` runs, in order:

1. `ps.addPinned(e)`
2. `onAnnotationMutation()` → `autoCapture.schedule()` — arms the 1500 ms debounce
3. `textController.beginNoteFor(e.id)` — opens **and focuses** the note editor

So the very pin that opens the editor arms the capture that will hide it. 1500 ms
later: `HIDE_CHROME` → `hideEditor()` → `captureVisibleTab` → `SHOW_CHROME`. That
window is two `chrome.tabs.sendMessage` round-trips plus the screenshot —
measured at roughly 80 ms in-browser, and 60-400 ms realistically.

Typing does **not** re-arm the debounce (only `onAnnotationMutation` does), so
capture #1 lands mid-sentence no matter how long the note takes. And one pin+note
produced **two** captures, because committing re-arms:

| t | event |
|---|---|
| 0 | pin → arms capture #1; editor opens, textarea focused |
| 1500 ms | **capture #1 fires mid-edit** → editor blinks, toolbar blinks, status flashes |
| T (user saves) | `addNote` → arms capture #2 |
| T+1500 ms | capture #2 → second set of blinks |

### Cause 2 — round-1 regression: the toolbar could be stranded invisible

`showChrome()` was written as
`toolbarEl.style.visibility = overlay.minimized ? 'hidden' : ''`, while
`setMinimized()` only ever writes `style.display`. Sequence: minimize → a capture
fires → `showChrome()` leaves `visibility:hidden` on the toolbar → the user clicks
the dot → `setMinimized(false)` restores `display` but not `visibility` → **the
toolbar is invisible for good**. The conditional was only meaningful back when
both mechanisms shared the `display` property.

### Cause 3 — the toolbar resized and re-centred twice per save

`.annotate-status` had `white-space: nowrap` and no width reservation, and is the
last flex child of a shrink-to-fit pill positioned `left: 50%;
transform: translateX(-50%)`. `flashStatus('Auto-saved')` swapped a ~220 px
counter string for an ~81 px one, shrinking the pill and shifting every button
sideways — then shifting back 2500 ms later. Two untransitioned layout jumps per
capture, four per pin given Cause 1's doubled captures.

Measured rendered widths (in-browser, at the overlay's font/size):

| string | width |
|---|---|
| `Auto-saved` | 81 px |
| `Re-snapshotted` | 107 px |
| `Nothing to undo` | 108 px |
| `Published — bundle downloaded` | 200 px |
| counter, 1-digit counts | 220 px |
| counter, 2-digit counts | 246 px |

### Cause 4 — ordinary mouse movement stole focus from the note textarea

`SelectController.onPointerMove` calls `focusSurface()` on every pointermove
(so Arrow keys can drive the DOM tree walk), guarded only by "is the surface
already focused". The pin→note cadence focuses the new note's textarea
immediately, so the first mouse twitch handed focus to the select surface. Once
focus leaves the textarea, `typingInField()` returns false and the window-level
capture-phase keydown handler takes over — so **Escape discarded the note and
dropped out of select mode instead of being handled by the editor**.

### Cause 5 — a failed `HIDE_CHROME` left the UI hidden forever

In `background/capture.ts`, `HIDE_CHROME` was sent *outside* the `try`. If that
send rejected (content listener throws before `sendResponse`, port closes),
`capturePage` threw before entering the `try`, the `finally` never ran, and
`SHOW_CHROME` was never sent. `autoSnapshot` swallows the error, so nothing else
would ever restore the overlay.

### Cause 6 — undoing a pin orphaned its auto-opened note editor

Surfaced by the E2E suite while validating Cause 1's fix. `performUndo` removed
the element and cascaded its *committed* notes, but never closed the **pending**
editor the pin→note cadence had opened. The editor outlived its pin, still
carrying `attachedTo: <deleted id>` — committing it would have produced a note
attached to an element that no longer exists, exactly the orphan the cascade
exists to prevent.

## Explicitly ruled out

Traced and cleared, so a future investigation need not re-tread them: SPA
`handleUrlChange` (its `lastUrl` guard is sound, and it *destroys* the editor
rather than blinking it), `applyMode`, `onResize`, `updateLayerHeight`,
`TextController.renderAll` (matches `[data-note-id]`, which the editor is not),
hover-highlight churn in `select.ts` (z-ordered below the editor, only touches
`[data-annotate-hover]`), full-page scroll-and-stitch (unreachable from the auto
path — `fullPage` is only ever set by the panel action), the background's
in-flight guard (no retry path exists), and the editor's own CSS (no transition
at all; only the one-shot `annotate-pop`, which `visibility` cannot restart).

## The fix

1. **Defer the auto-capture while a note editor is open.** New pure helper
   `content/lib/capture-defer.ts` (`decideAutoCapture`) drives the debouncer
   callback: while `textController.isEditing`, re-arm instead of capturing.
   Committing re-arms via `addNote → onAnnotationMutation`; Esc/empty-commit is
   picked up on the next tick. A `MAX_EDIT_DEFER_MS` (30 s) safety valve captures
   anyway, so an abandoned-open editor can never leave a page un-snapshotted.
   Extracted as a pure function because the callback lives inside `main()`, which
   is assembly-only and untestable — same pattern as `lib/debounce.ts`.
2. **`showChrome()` clears `visibility` unconditionally** (Cause 2).
3. **`.annotate-status { min-width: 248px }`** (Cause 3) — covers every flash
   string and counters up to 2 digits, from the measured table above.
4. **Focus/caret save+restore across a capture** in `hideEditor`/`showEditor`
   (Cause 1's focus half), resolving the focus owner via
   `editorEl.getRootNode().activeElement` so it works inside the closed shadow
   root. Only restores if the textarea actually held focus.
5. **`focusSurface()` never takes focus from a `TEXTAREA`/`INPUT`/contenteditable**
   (Cause 4).
6. **`HIDE_CHROME` moved inside the `try`**, and `SHOW_CHROME` send errors
   swallowed so cleanup noise can't mask the real failure (Cause 5).
7. **`TextController.cancelNoteFor(elementId)`**, called from `performUndo`
   (Cause 6).

## Invariants introduced

- **Minimize owns `display`; capture-hide owns `visibility`.** Each writes only
  its own property, so the two compose. Never condition one on the other.
- **Never auto-capture while a note editor is open** (bounded by a safety valve).
- **Never steal keyboard focus from a live text field.**

## Verification

Unit/integration: 766 tests pass. Added `tests/unit/capture-defer.test.ts`, a
minimize×capture regression test, focus/caret restore + "don't steal focus back"
tests, `cancelNoteFor` tests, and two `capturePage` hardening tests. E2E: back to
the 2 pre-existing unrelated failures (stale hardcoded `0.3.0` manifest-version
assertions in `qa-sweep`/`submit`).

Measured in a real Chrome via CDP against the built extension:

| check | result |
|---|---|
| editor visibility while open, 137 samples over 8 s | **0** hidden samples (was: hidden at ~1500 ms) |
| capture after the note is committed | fires ~1.55 s later, ~80 ms hide, screenshot stored (81 KB) |
| toolbar width/left through a full auto-save | **1** distinct width, **1** distinct left (was: 2 of each) |
| capture while minimized, then restore | toolbar returns (`visibility: visible`, `display: flex`) |

## Amends

`2026-07-13-v1.3-flow-plan.md` §"Cross-workstream seams traced (no fix needed)"
signed this seam off. It was right that the note *text* survives a capture, but
it only checked data integrity — never whether hiding the editor mid-edit was
visually or interactionally acceptable. That is the gap this document closes.
