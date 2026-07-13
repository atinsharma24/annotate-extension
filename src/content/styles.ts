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
  gap: 4px;
  padding: 6px 10px;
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
  padding: 6px 9px;
  border-radius: 999px;
  background: transparent;
  color: #e8e8ec;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.annotate-toolbar button:hover {
  background: rgba(255, 255, 255, 0.12);
}
.annotate-toolbar button:active {
  background: rgba(255, 255, 255, 0.2);
}

/* Active mode button, driven by [data-mode] on the toolbar. */
.annotate-toolbar[data-mode='draw'] button[data-mode='draw'],
.annotate-toolbar[data-mode='select'] button[data-mode='select'],
.annotate-toolbar[data-mode='text'] button[data-mode='text'] {
  background: #4463f0;
  color: #ffffff;
}

.annotate-sep {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: rgba(255, 255, 255, 0.16);
  flex: none;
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
  width: 16px;
  height: 16px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid transparent;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25);
}
.annotate-toolbar .annotate-swatch[aria-pressed='true'] {
  border-color: #ffffff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.4);
}

/* --- Status / annotation counter --- */
.annotate-status {
  margin-left: 4px;
  padding: 0 6px;
  font-size: 12px;
  color: #9a9aa3;
  white-space: nowrap;
}
`
