# Annotate — Technical Design (v1)

**Date:** 2026-07-13 · **Status:** Validated via brainstorming session · **Source:** PRD v1.0 ("Annotation Feedback Chrome Extension")

A Manifest V3 Chrome extension that turns visual UI feedback into structured, AI-readable artifacts: annotate live pages (draw / element select / text notes) across a multi-page session, then publish a local zip bundle (screenshots + `annotations.json` + `notes.md`) designed to be dropped into Claude Code. No backend, no accounts, no network calls.

## Decisions made in this design

| Decision | Choice | Rationale |
|---|---|---|
| Overlay UI stack | Vanilla TS + closed Shadow DOM | Smallest bundle, fastest injection, host-page CSS isolation; right-sized for toolbar + canvas + note boxes |
| Selector engine | `@medv/finder` + custom policy layer | Battle-tested shortest-unique-selector core; our rules for id → data-* → stable-class → nth-child cascade and hashed-class filtering |
| Zip | fflate | Smaller and faster than JSZip; PNGs stored `level: 0` |
| Build | Vite + CRXJS, TypeScript strict | Standard MV3 DX with HMR |
| Screenshot burn-in | Hide chrome UI, keep annotation visuals, then `captureVisibleTab` | Annotations captured naturally; zero compositing code |
| Session storage | `chrome.storage.local` + `unlimitedStorage` | Survives reloads and browser restarts; screenshots as data-URLs need headroom |

## 1. Architecture & Components

Three runtime contexts:

**Content script** — injected on toolbar activation (not on every page load). Owns the Shadow DOM overlay (toolbar, drawing canvas, element highlights, note boxes), all annotation state for the current page, DOM inspection (hover/pin), and selector generation. All UI lives inside one `<div>` host with a **closed shadow root** and managed `pointer-events`; the selector engine explicitly skips anything under the host node.

**Background service worker** — stateless coordinator. Handles `chrome.tabs.captureVisibleTab` (background-only API), assembles the zip with fflate at publish, triggers `chrome.downloads`, and relays session lifecycle across navigations (re-injecting the content script via `tabs.onUpdated` when a session is active).

**Popup** — minimal: Start/Resume session, session summary (N pages, M annotations), Publish, Discard. The in-page toolbar duplicates Capture/Publish, so the popup is rarely needed mid-flow.

**State ownership:** one active session at a time, stored in `chrome.storage.local` keyed by session ID. The content script is the single writer for the current page's annotations; the background writes only screenshots and lifecycle fields — this split avoids write races.

**Messaging:** typed `chrome.runtime.sendMessage` commands (`CAPTURE_PAGE`, `PUBLISH`, `DISCARD`, `SESSION_STATUS`) as a discriminated union in `src/shared/types.ts`.

## 2. Session Model & Data Flow

```
session: { id, created_at, status: "active" | "publishing", pages: PageEntry[] }
```

- A `PageEntry` is created lazily — on **first annotation or Capture**, not on navigation. Until captured it holds `url`, `title`, viewport info, and live annotation state; Capture stamps `captured_at` and attaches the screenshot.
- Pages annotated but never captured still export (JSON + notes, `screenshot: null`) with a publish-time warning — annotations are data even without pixels.
- **Navigation continuity:** on regular navigation the content script dies; the background re-injects it if a session is active, and it rehydrates from storage. SPA route changes are detected in-page (History API patch + `popstate`); a URL change means "new current page", prior annotations stay bound to their page entry.
- **Write cadence:** current-page state is in-memory, flushed to storage debounced (~500 ms) and on `visibilitychange`/`pagehide` — a reload loses at most ~0.5 s of work.
- **Coordinates:** drawings and floating notes store *document* coordinates (scroll-independent); element pins store both viewport and document bboxes per the PRD schema. Viewport positions are derived from current scroll at capture time for the "N annotations not visible" check.

## 3. Capture & Export Pipeline

**Capture:**
1. Content script checks for out-of-viewport annotations → "N annotations not visible — scroll to include or capture anyway" warning.
2. Hides *chrome UI* (toolbar, hover tooltip) but keeps *annotation visuals* (strokes, pinned outlines with E-badges, note boxes).
3. Sends `CAPTURE_PAGE`; background calls `captureVisibleTab` — annotations are burned in with no compositing step.
4. PNG data-URL + URL/title/viewport/DPR written to the page entry.
5. Pinned selectors are re-verified; non-resolving ones get `"stale": true`. Toolbar reappears with "Page N captured ✓".

`captureVisibleTab` is quota-limited (~2 calls/sec); capture is user-initiated per page, but the button debounces to guard double-clicks.

**Publish:** background reads the session and builds in memory: `manifest.json`, `annotations.json` (PRD schema v1.0, verbatim), `notes.md` (grouped by page; each note references its E-id and quotes the element's text excerpt), and one PNG per captured page. fflate zips (PNGs `level: 0`); `chrome.downloads.download` saves `feedback-session-<ISO-timestamp>.zip`. On success the session is deleted; **on failure it stays intact** and the error surfaces in the popup — a failed publish never loses a session.

## 4. Selector Engine & CSS Capture

Policy layer wrapping `@medv/finder`:

1. **id** — if present and not machine-generated (reject patterns like `/^(ember|radix|:r)/` and high-entropy strings).
2. **data attributes** — `data-testid`, `data-test`, `data-cy`, then other stable `data-*`.
3. **Stable classes** — filtered through a hashed-class detector (reject `css-1x2y3z`, `_button_x8f2k`, `sc-*`, high-entropy tokens). Tailwind utilities pass but are deprioritized against semantic classes.
4. **Structural fallback** — nth-child path from the nearest stable ancestor (finder native).

**Verification before storing:** `document.querySelectorAll(sel)` must return exactly the pinned node, else fall to the next strategy; the absolute fallback (full nth-child path from `body`) always resolves. KR1 (100% re-resolvable selectors) is true by construction and re-checked at capture time (`stale` flag).

**Curated computed CSS** at pin time: the PRD property list plus a `parent_layout` object (`display`, `flex-direction`/`grid-template-columns`, `gap`, `align-items`, `justify-content` of the parent) — misalignment feedback almost always needs parent layout context.

**Extension-node exclusion:** the overlay host carries `data-annotate-root`; hover targeting uses `elementsFromPoint` and skips anything inside it; the selector engine throws if asked to describe an overlay node.

## 5. Edge Cases & Error Handling

- **Restricted pages** (`chrome://`, Web Store, PDF viewer): background checks the URL scheme before injection; popup shows "Can't annotate this page."
- **iframes:** `elementsFromPoint` stops at the iframe boundary; the iframe element is pinnable, its internals are not (v1 stance per PRD).
- **Zoom/DPR changes mid-session:** viewport metadata stamped per-capture, not per-session.
- **Storage pressure:** soft-cap warning at 30 pages; publish still works beyond it.
- **Session corruption:** rehydration validates a schema guard; unparseable sessions offer "export raw / discard" instead of crashing the toolbar.
- **Dynamic DOM:** pinned metadata is kept as captured (true at pin time); `stale: true` if the selector no longer resolves at capture.

## 6. Testing

1. **Unit (Vitest):** selector policy (hashed-class detector, id rejection), coordinate math (document↔viewport), schema serialization, notes.md rendering. Most correctness lives here as pure functions.
2. **Integration (Vitest + happy-dom):** pin-element flow against fixture DOMs modeled on React/Vue apps with hashed classes — fixtures derived from Vector, LEVVL, and GEO Platform frontends (the PRD's named selector-quality risk).
3. **E2E (Playwright, extension loaded):** annotate test page → capture → publish → unzip → assert `annotations.json` validates and **every selector re-resolves on the source page**. This E2E is the KR1 measurement, automated.

## 7. Project Structure

```
src/
├── content/        # overlay UI, modes (draw/select/text), selector engine, page session
├── background/     # capture, zip assembly, downloads, injection lifecycle
├── popup/          # session summary, publish/discard
└── shared/         # types.ts (message protocol), schema, storage helpers
tests/
├── unit/
├── integration/    # + fixtures/
└── e2e/
```

Build: Vite + CRXJS, TypeScript strict. Dependencies: `@medv/finder`, `fflate`. No network calls anywhere.

## Out of scope (v1, per PRD)

Backend/accounts/cloud sync, integrations (Sheets/Airtable), PDF export, full-page stitching, video/GIF, cross-origin iframe internals, ticketing features.
