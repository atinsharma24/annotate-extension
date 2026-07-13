// Styles injected into the overlay's closed shadow root.
// :host { all: initial } isolates us from page CSS; everything below is self-contained.
export const OVERLAY_CSS = `
:host {
  all: initial;
}

* {
  box-sizing: border-box;
}

/* --- Annotation layer: document-space canvas/pins/notes container. ---
   Click-through by default so the page stays usable; mode-specific
   surfaces (draw canvas, note boxes) opt back in with pointer-events: auto. */
.annotation-layer {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  pointer-events: none;
  z-index: 2147483646;
}

/* --- Chrome layer: toolbar, tooltips. Hidden during capture. --- */
.chrome-layer {
  pointer-events: none;
}
.chrome-layer > * {
  pointer-events: auto;
}

/* --- Toolbar --- */
.annotate-toolbar {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: 999px;
  background: rgba(24, 24, 28, 0.94);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.08);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1;
  color: #e8e8ec;
  user-select: none;
}

.annotate-toolbar button {
  appearance: none;
  border: none;
  margin: 0;
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: transparent;
  color: #e8e8ec;
  font: inherit;
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
  position: relative;
  transition: background-color 120ms ease, box-shadow 120ms ease;
}
.annotate-toolbar button:hover {
  background: rgba(255, 255, 255, 0.12);
}
.annotate-toolbar button:active {
  background: rgba(255, 255, 255, 0.2);
}

/* Active mode button, driven by [data-mode] on the toolbar. Accent chip +
   subtle ring so the current mode reads at a glance (not just a color swap). */
.annotate-toolbar[data-mode='browse'] button[data-mode='browse'],
.annotate-toolbar[data-mode='draw'] button[data-mode='draw'],
.annotate-toolbar[data-mode='select'] button[data-mode='select'],
.annotate-toolbar[data-mode='text'] button[data-mode='text'] {
  background: #4463f0;
  color: #ffffff;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25), 0 2px 6px rgba(68, 99, 240, 0.5);
}
.annotate-toolbar[data-mode='browse'] button[data-mode='browse']:hover,
.annotate-toolbar[data-mode='draw'] button[data-mode='draw']:hover,
.annotate-toolbar[data-mode='select'] button[data-mode='select']:hover,
.annotate-toolbar[data-mode='text'] button[data-mode='text']:hover {
  background: #3a56d6;
}

.annotate-sep {
  width: 1px;
  height: 22px;
  margin: 0 5px;
  background: rgba(255, 255, 255, 0.24);
  flex: none;
}

/* --- Shape-tool palette: only shown while drawing. --- */
.annotate-tools {
  display: none;
  align-items: center;
  gap: 4px;
  margin: 0 2px;
}
.annotate-toolbar[data-mode='draw'] .annotate-tools {
  display: flex;
}
.annotate-toolbar .annotate-tool {
  font-size: 16px;
}
.annotate-toolbar .annotate-tool[data-active] {
  background: #4463f0;
  color: #ffffff;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25), 0 2px 6px rgba(68, 99, 240, 0.5);
}

/* --- Color swatches: only shown while drawing. --- */
.annotate-swatches {
  display: none;
  align-items: center;
  gap: 6px;
  margin: 0 4px;
}
.annotate-toolbar[data-mode='draw'] .annotate-swatches {
  display: flex;
}
.annotate-toolbar .annotate-swatch {
  min-width: 20px;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid transparent;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25);
}
.annotate-toolbar .annotate-swatch:hover {
  background: transparent;
}
.annotate-toolbar .annotate-swatch[aria-pressed='true'] {
  border-color: #ffffff;
  box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.5), 0 0 0 3px #ffffff;
}

/* --- Status / annotation counter --- */
.annotate-status {
  margin-left: 4px;
  padding: 0 8px;
  font-size: 12px;
  line-height: 1.3;
  color: #b6b6bf;
  white-space: nowrap;
}

/* ===================================================================
   Note UI. Both the editor and the note boxes live INSIDE the
   annotation layer (document-space, position: absolute), so their
   styles belong here in OVERLAY_CSS rather than the chrome layer.

   Stacking / pointer model (mirrors index.ts's text-surface handler):
   the text surface sits at z 2147483644 with pointer-events: auto in
   text mode. The editor (2147483646) and note × button (auto) render
   ABOVE it so they receive their own clicks; the note box body stays
   click-through so a stray click falls to the surface and is
   hit-tested there instead of opening a second editor.
   =================================================================== */

/* --- Note editor: compact dark card matching the toolbar --- */
.annotate-note-editor {
  position: absolute;
  z-index: 2147483646;
  pointer-events: auto;
  width: 260px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: rgba(24, 24, 28, 0.96);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.08);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
}

.annotate-note-input {
  appearance: none;
  width: 100%;
  min-height: 60px;
  margin: 0;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(0, 0, 0, 0.28);
  color: #f2f2f5;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.4;
  resize: none;
  outline: none;
}
.annotate-note-input::placeholder {
  color: #8a8a93;
}
.annotate-note-input:focus {
  border-color: #4463f0;
}

.annotate-note-hint {
  font-size: 11px;
  line-height: 1;
  color: #8a8a93;
  user-select: none;
}

.annotate-note-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.annotate-note-editor button {
  appearance: none;
  margin: 0;
  padding: 5px 12px;
  border-radius: 6px;
  border: none;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.annotate-note-save {
  background: #4463f0;
  color: #ffffff;
}
.annotate-note-save:hover {
  background: #3a56d6;
}
.annotate-note-cancel {
  background: transparent;
  color: #cfcfd6;
}
.annotate-note-cancel:hover {
  background: rgba(255, 255, 255, 0.12);
}

/* --- Note box: sticky-note look. Body is click-through; only the
   × delete button opts back into pointer events. --- */
.annotate-note {
  position: absolute;
  z-index: 2147483645;
  pointer-events: none;
  display: inline-flex;
  align-items: flex-start;
  gap: 6px;
  max-width: 240px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid #e6d980;
  background: #fff8c5;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  color: #24242a;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Small dark chip badge (N1/N2), matching the E-badge visual language. */
.annotate-note-badge {
  flex: none;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: rgba(24, 24, 28, 0.94);
  color: #ffffff;
  font-weight: 700;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

.annotate-note-text {
  flex: 1 1 auto;
  white-space: pre-wrap;
}

/* × delete: the one interactive part of an otherwise click-through box.
   Hidden until the box is hovered. */
.annotate-note-delete {
  flex: none;
  pointer-events: auto;
  appearance: none;
  width: 16px;
  height: 16px;
  margin: -2px -2px 0 0;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.08);
  color: #6b6b52;
  font-family: inherit;
  font-size: 13px;
  line-height: 14px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease;
}
.annotate-note:hover .annotate-note-delete {
  opacity: 1;
}
.annotate-note-delete:hover {
  background: rgba(0, 0, 0, 0.2);
  color: #24242a;
}

/* ===================================================================
   Pure-CSS tooltips. Any element with [data-tip] shows a dark chip
   below it on hover — no JS. pointer-events: none so it never
   swallows clicks; a short transition delay avoids flicker.
   =================================================================== */
[data-tip]::after {
  content: attr(data-tip);
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  padding: 5px 9px;
  border-radius: 6px;
  background: rgba(24, 24, 28, 0.96);
  color: #ffffff;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 12px;
  line-height: 1.2;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
  transition: opacity 120ms ease 350ms;
  z-index: 2147483647;
}
/* Small arrow pointing up at the button, above the tooltip chip. */
[data-tip]::before {
  content: '';
  position: absolute;
  top: calc(100% + 3px);
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-bottom-color: rgba(24, 24, 28, 0.96);
  pointer-events: none;
  opacity: 0;
  transition: opacity 120ms ease 350ms;
  z-index: 2147483647;
}
[data-tip]:hover::after,
[data-tip]:hover::before {
  opacity: 1;
}
/* The minimized dot's tooltip points DOWN, so flip its arrow to the bottom. */
.annotate-dot[data-tip]::before {
  top: auto;
  bottom: calc(100% + 3px);
  border-bottom-color: transparent;
  border-top-color: rgba(24, 24, 28, 0.96);
}

/* ===================================================================
   Minimize-to-dot: the whole chrome collapses to one 36px circle in
   the bottom-right. Its tooltip points UP so it never clips offscreen.
   =================================================================== */
.annotate-dot {
  position: fixed;
  right: 16px;
  bottom: 16px;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(24, 24, 28, 0.94);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.08);
  color: #e8e8ec;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  animation: annotate-dot-pulse 2.4s ease-out infinite;
}
.annotate-dot:hover {
  animation-play-state: paused;
}
@keyframes annotate-dot-pulse {
  0% { box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.08), 0 0 0 0 rgba(68, 99, 240, 0.5); }
  70% { box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.08), 0 0 0 10px rgba(68, 99, 240, 0); }
  100% { box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.08), 0 0 0 0 rgba(68, 99, 240, 0); }
}
@media (prefers-reduced-motion: reduce) {
  .annotate-dot { animation: none; }
}
.annotate-dot::after {
  top: auto;
  bottom: calc(100% + 8px);
}

/* ===================================================================
   Toast: transient pill under the toolbar; anchored to the dot while
   minimized (.annotate-toast-min).
   =================================================================== */
.annotate-toast {
  position: fixed;
  top: 62px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(24, 24, 28, 0.96);
  color: #f2f2f5;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.08);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.2;
  pointer-events: none;
  white-space: nowrap;
}
.annotate-toast-min {
  top: auto;
  bottom: 60px;
  left: auto;
  right: 16px;
  transform: none;
}

/* ===================================================================
   First-run hint: dismissible 3-step strip under the toolbar.
   =================================================================== */
.annotate-hint {
  position: fixed;
  top: 62px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 560px;
  padding: 8px 10px 8px 14px;
  border-radius: 10px;
  background: rgba(24, 24, 28, 0.96);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.08);
  color: #e8e8ec;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 12px;
  line-height: 1.35;
}
.annotate-hint-text {
  flex: 1 1 auto;
}
.annotate-hint-close {
  flex: none;
  appearance: none;
  border: none;
  margin: 0;
  padding: 2px 6px;
  border-radius: 6px;
  background: transparent;
  color: #cfcfd6;
  font-family: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.annotate-hint-close:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

/* ===================================================================
   Mode cursors — applied to the mode surfaces by index.ts.
   =================================================================== */
/* Browse mode releases all input surfaces (pointer-events:none, surfaces
   display:none in index.ts's applyMode), so the page shows its own default
   cursor — nothing to override here. */
.annotate-cursor-draw { cursor: crosshair; }
.annotate-cursor-select { cursor: copy; }
.annotate-cursor-text { cursor: text; }
`
