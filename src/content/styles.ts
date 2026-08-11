// Styles injected into the overlay's closed shadow root.
// :host { all: initial } isolates us from page CSS; everything below is
// self-contained and token-driven — every color/radius/shadow/motion value
// flows from src/shared/theme.ts via var(--an-*). The theme runtime sets
// data-theme on the host, so [data-theme='dark'] flips the whole overlay.
import { themeCss } from '../shared/theme'

// NOTE: `all: initial` (below) resets inherited/box properties but per spec does
// NOT reset custom properties, so the --an-* block declared on :host survives.
export const OVERLAY_CSS = `
${themeCss('host')}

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

/* ===================================================================
   Toolbar — glassy floating pill.
   =================================================================== */
.annotate-toolbar {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--an-r-pill);
  background: var(--an-glass);
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  box-shadow: var(--an-shadow-float);
  font-family: var(--an-font-sans);
  font-size: 13px;
  line-height: 1;
  color: var(--an-text-primary);
  user-select: none;
  animation: annotate-rise var(--an-dur-panel) var(--an-ease-out) both;
}

/* Brand mark at the far left — a quiet identity anchor, non-interactive. */
.annotate-brand {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  margin: 0 2px 0 4px;
  border-radius: var(--an-r-md);
  color: var(--an-on-accent);
  background: var(--an-gradient);
  box-shadow: 0 2px 6px -1px rgba(var(--an-accent-rgb), 0.5);
  flex: none;
}
.annotate-brand svg { width: 18px; height: 18px; }

/* Icon sizing helper shared by every button glyph. */
.an-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
}

.annotate-toolbar button {
  appearance: none;
  border: none;
  margin: 0;
  min-width: 34px;
  height: 34px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--an-r-md);
  background: transparent;
  color: var(--an-text-secondary);
  font: inherit;
  line-height: 1;
  cursor: pointer;
  position: relative;
  transition: background-color var(--an-dur-hover) var(--an-ease-out),
    color var(--an-dur-hover) var(--an-ease-out),
    transform var(--an-dur-hover) var(--an-ease-out);
}
.annotate-toolbar button:hover {
  background: var(--an-accent-muted);
  color: var(--an-accent-text);
}
.annotate-toolbar button:active {
  transform: scale(0.94);
}
.annotate-toolbar button:focus-visible {
  outline: 2px solid var(--an-accent);
  outline-offset: 2px;
}

/* --- Mode group with a sliding active-indicator behind the current mode. --- */
.annotate-modes {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
}
.annotate-mode-indicator {
  position: absolute;
  top: 0;
  left: 0;
  width: 34px;
  height: 34px;
  border-radius: var(--an-r-md);
  background: var(--an-gradient);
  box-shadow: 0 2px 8px -1px rgba(var(--an-accent-rgb), 0.55);
  transform: translateX(0);
  transition: transform var(--an-dur-enter) var(--an-ease-out);
  pointer-events: none;
  z-index: 0;
}
/* Step = button width (34) + gap (4) = 38px. */
.annotate-toolbar[data-mode='draw'] .annotate-mode-indicator { transform: translateX(38px); }
.annotate-toolbar[data-mode='select'] .annotate-mode-indicator { transform: translateX(76px); }
.annotate-toolbar[data-mode='text'] .annotate-mode-indicator { transform: translateX(114px); }

.annotate-modes button {
  position: relative;
  z-index: 1;
}
/* The active mode's glyph rides on the gradient indicator → white, no hover bg. */
.annotate-toolbar[data-mode='browse'] button[data-mode='browse'],
.annotate-toolbar[data-mode='draw'] button[data-mode='draw'],
.annotate-toolbar[data-mode='select'] button[data-mode='select'],
.annotate-toolbar[data-mode='text'] button[data-mode='text'] {
  color: var(--an-on-accent);
  background: transparent;
}
.annotate-toolbar[data-mode='browse'] button[data-mode='browse']:hover,
.annotate-toolbar[data-mode='draw'] button[data-mode='draw']:hover,
.annotate-toolbar[data-mode='select'] button[data-mode='select']:hover,
.annotate-toolbar[data-mode='text'] button[data-mode='text']:hover {
  background: transparent;
  color: var(--an-on-accent);
}

.annotate-sep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background: var(--an-border-default);
  flex: none;
}

/* --- Shape-tool palette + swatches: revealed (animated) in draw mode. --- */
.annotate-tools,
.annotate-swatches {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 0;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  transition: max-width var(--an-dur-panel) var(--an-ease-out),
    opacity var(--an-dur-enter) var(--an-ease-out),
    margin var(--an-dur-panel) var(--an-ease-out);
}
.annotate-toolbar[data-mode='draw'] .annotate-tools {
  max-width: 220px;
  opacity: 1;
  pointer-events: auto;
  margin: 0 2px;
}
.annotate-toolbar[data-mode='draw'] .annotate-swatches {
  max-width: 160px;
  opacity: 1;
  pointer-events: auto;
  margin: 0 2px;
}
.annotate-toolbar .annotate-tool[data-active] {
  color: var(--an-accent-text);
  background: var(--an-accent-muted);
  box-shadow: inset 0 0 0 1px var(--an-accent);
}

.annotate-toolbar .annotate-swatch {
  min-width: 24px;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: var(--an-r-pill);
  border: 2px solid transparent;
  box-shadow: inset 0 0 0 1px var(--an-tint-dark);
}
.annotate-toolbar .annotate-swatch:hover {
  background: transparent;
  transform: scale(1.08);
}
.annotate-toolbar .annotate-swatch[aria-pressed='true'] {
  box-shadow: 0 0 0 2px var(--an-bg-surface), 0 0 0 4px var(--an-accent);
}

/* --- Theme toggle: sun in dark theme, moon in light theme. --- */
.annotate-theme-toggle .an-ico-sun { display: none; }
.annotate-theme-toggle .an-ico-moon { display: inline-flex; }
:host([data-theme='dark']) .annotate-theme-toggle .an-ico-sun { display: inline-flex; }
:host([data-theme='dark']) .annotate-theme-toggle .an-ico-moon { display: none; }

/* --- Status / annotation counter ---
   min-width reserves room for the counter string so the pill never resizes when
   flashStatus() swaps in a short message. The toolbar is a shrink-to-fit pill
   centred with translateX(-50%), so WITHOUT this reservation every flash
   ("Auto-saved", "Re-snapshotted", "Nothing to undo") shrank the pill and jumped
   every button sideways — then jumped back when the flash expired. Two visible
   layout jumps per auto-save.
   248px is measured, not guessed — rendered widths in-browser at this font/size:
   "Auto-saved" 81px · "Re-snapshotted" 107px · "Nothing to undo" 108px ·
   "Published — bundle downloaded" 200px · counter at 1 digit 220px · counter at
   2 digits ("12 pins · 12 notes · 12 drawings · page 12") 246px. So 248px covers
   every flash string AND counters up to 2 digits. Beyond that (3-digit counts,
   the ≥30-page hint) it still grows, but that drift is gradual and one-way
   rather than a flash-and-revert. */
.annotate-status {
  margin-left: 2px;
  padding: 0 8px;
  min-width: 248px;
  font-size: 12px;
  line-height: 1.3;
  color: var(--an-text-muted);
  white-space: nowrap;
}

/* ===================================================================
   Note UI (editor + boxes) — document-space, so it lives here.
   =================================================================== */
.annotate-note-editor {
  position: absolute;
  z-index: 2147483646;
  pointer-events: auto;
  width: 264px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--an-r-xl);
  background: var(--an-bg-elevated);
  box-shadow: var(--an-shadow-lg), 0 0 0 1px var(--an-border-subtle);
  font-family: var(--an-font-sans);
  color: var(--an-text-primary);
  animation: annotate-pop var(--an-dur-enter) var(--an-ease-out) both;
  transform-origin: top left;
}

.annotate-note-input {
  appearance: none;
  width: 100%;
  min-height: 62px;
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--an-r-md);
  border: 1px solid var(--an-border-default);
  background: var(--an-bg-subtle);
  color: var(--an-text-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.45;
  resize: none;
  outline: none;
  transition: border-color var(--an-dur-hover) var(--an-ease-out),
    box-shadow var(--an-dur-hover) var(--an-ease-out);
}
.annotate-note-input::placeholder { color: var(--an-text-muted); }
.annotate-note-input:focus {
  border-color: var(--an-accent);
  box-shadow: 0 0 0 3px var(--an-accent-muted);
}

.annotate-note-hint {
  font-size: 11px;
  line-height: 1;
  color: var(--an-text-muted);
  user-select: none;
}

.annotate-note-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.annotate-note-editor button {
  appearance: none;
  margin: 0;
  padding: 7px 14px;
  border-radius: var(--an-r-md);
  border: none;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background var(--an-dur-hover) var(--an-ease-out),
    transform var(--an-dur-hover) var(--an-ease-out);
}
.annotate-note-editor button:active { transform: scale(0.96); }
.annotate-note-editor button:focus-visible {
  outline: 2px solid var(--an-accent);
  outline-offset: 2px;
}
.annotate-note-save {
  background: var(--an-gradient);
  color: var(--an-on-accent);
  box-shadow: 0 2px 8px -2px rgba(var(--an-accent-rgb), 0.6);
}
.annotate-note-save:hover { background: var(--an-gradient-hover); }
.annotate-note-cancel {
  background: transparent;
  color: var(--an-text-secondary);
}
.annotate-note-cancel:hover { background: var(--an-accent-muted); color: var(--an-accent-text); }

/* --- Note box: refined sticky-note. Body click-through; only × opts in. --- */
.annotate-note {
  position: absolute;
  z-index: 2147483645;
  pointer-events: none;
  display: inline-flex;
  align-items: flex-start;
  gap: 7px;
  max-width: 240px;
  padding: 8px 10px;
  border-radius: var(--an-r-lg);
  border: 1px solid var(--an-note-border);
  border-left: 3px solid var(--an-note-border);
  background: var(--an-note-bg);
  box-shadow: var(--an-shadow-md);
  font-family: var(--an-font-sans);
  font-size: 13px;
  line-height: 1.45;
  color: var(--an-note-text);
  overflow-wrap: anywhere;
  word-break: break-word;
  animation: annotate-pop var(--an-dur-enter) var(--an-ease-out) both;
}

.annotate-note-badge {
  flex: none;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--an-r-pill);
  background: var(--an-gradient);
  color: var(--an-on-accent);
  font-weight: 700;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

.annotate-note-text {
  flex: 1 1 auto;
  white-space: pre-wrap;
}

.annotate-note-delete {
  flex: none;
  pointer-events: auto;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin: -2px -3px 0 0;
  padding: 0;
  border: none;
  border-radius: var(--an-r-md);
  background: transparent;
  color: var(--an-note-text);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--an-dur-hover) var(--an-ease-out),
    background-color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-note:hover .annotate-note-delete { opacity: 0.7; }
.annotate-note-delete:hover { opacity: 1; background: var(--an-tint-dark); }
.annotate-note:focus-within .annotate-note-delete,
.annotate-note-delete:focus-visible { opacity: 1; }
.annotate-note-delete:focus-visible { outline: 2px solid var(--an-accent); outline-offset: 1px; }
.annotate-note-delete svg { width: 13px; height: 13px; }

/* ===================================================================
   Tooltips — token surface + arrow, soft fade/scale, 350ms delay.
   =================================================================== */
[data-tip]::after {
  content: attr(data-tip);
  position: absolute;
  top: calc(100% + 9px);
  left: 50%;
  transform: translateX(-50%) translateY(-3px) scale(0.96);
  padding: 5px 9px;
  border-radius: var(--an-r-md);
  background: var(--an-glass-strong);
  backdrop-filter: blur(8px) saturate(140%);
  -webkit-backdrop-filter: blur(8px) saturate(140%);
  color: var(--an-text-primary);
  font-family: var(--an-font-sans);
  font-size: 12px;
  line-height: 1.2;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  box-shadow: var(--an-shadow-md), 0 0 0 1px var(--an-border-subtle);
  transition: opacity var(--an-dur-hover) var(--an-ease-out) 350ms,
    transform var(--an-dur-hover) var(--an-ease-out) 350ms;
  z-index: 2147483647;
}
[data-tip]::before {
  content: '';
  position: absolute;
  top: calc(100% + 4px);
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-bottom-color: var(--an-glass-strong);
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--an-dur-hover) var(--an-ease-out) 350ms;
  z-index: 2147483647;
}
[data-tip]:hover::after {
  opacity: 1;
  transform: translateX(-50%) translateY(0) scale(1);
}
[data-tip]:hover::before { opacity: 1; }
/* The minimized dot's tooltip points DOWN, so flip its arrow to the bottom. */
.annotate-dot[data-tip]::before {
  top: auto;
  bottom: calc(100% + 4px);
  border-bottom-color: transparent;
  border-top-color: var(--an-glass-strong);
}

/* ===================================================================
   Minimize-to-FAB: the chrome collapses to a gradient brand button.
   =================================================================== */
.annotate-dot {
  position: fixed;
  right: 16px;
  bottom: 16px;
  width: 48px;
  height: 48px;
  padding: 0;
  border: none;
  border-radius: var(--an-r-pill);
  background: var(--an-gradient);
  box-shadow: var(--an-shadow-float);
  color: var(--an-on-accent);
  font-family: var(--an-font-sans);
  cursor: pointer;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform var(--an-dur-enter) var(--an-ease-out),
    box-shadow var(--an-dur-enter) var(--an-ease-out);
  animation: annotate-dot-pulse 2.6s var(--an-ease-out) infinite;
}
.annotate-dot:hover {
  transform: scale(1.06);
  animation-play-state: paused;
}
.annotate-dot:active { transform: scale(0.95); }
.annotate-dot:focus-visible { outline: 2px solid var(--an-accent); outline-offset: 3px; }
.annotate-dot svg { width: 24px; height: 24px; }
/* Page-count badge riding the FAB's top-right. */
.annotate-dot-count {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--an-r-pill);
  background: var(--an-bg-elevated);
  color: var(--an-accent-text);
  border: 1px solid var(--an-border-subtle);
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
}
@keyframes annotate-dot-pulse {
  0% { box-shadow: var(--an-shadow-float), 0 0 0 0 rgba(var(--an-accent-rgb), 0.45); }
  70% { box-shadow: var(--an-shadow-float), 0 0 0 12px rgba(var(--an-accent-rgb), 0); }
  100% { box-shadow: var(--an-shadow-float), 0 0 0 0 rgba(var(--an-accent-rgb), 0); }
}
.annotate-dot::after { top: auto; bottom: calc(100% + 9px); }

/* ===================================================================
   Toast — glassy pill with a leading mark, rise/settle motion.
   =================================================================== */
.annotate-toast {
  position: fixed;
  top: 66px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 16px;
  border-radius: var(--an-r-pill);
  background: var(--an-glass);
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  color: var(--an-text-primary);
  box-shadow: var(--an-shadow-float);
  font-family: var(--an-font-sans);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.2;
  pointer-events: none;
  white-space: nowrap;
  animation: annotate-toast-in var(--an-dur-enter) var(--an-ease-out) both;
}
.annotate-toast .an-ico { color: var(--an-accent-text); }
.annotate-toast .an-ico svg { width: 16px; height: 16px; }
.annotate-toast-min {
  top: auto;
  bottom: 74px;
  left: auto;
  right: 16px;
  transform: none;
  animation: none;
}

/* ===================================================================
   First-run hint — elevated card with numbered icon steps.
   =================================================================== */
.annotate-hint {
  position: fixed;
  top: 66px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 600px;
  padding: 12px 12px 12px 16px;
  border-radius: var(--an-r-xl);
  background: var(--an-bg-elevated);
  box-shadow: var(--an-shadow-lg), 0 0 0 1px var(--an-border-subtle);
  color: var(--an-text-secondary);
  font-family: var(--an-font-sans);
  font-size: 12px;
  line-height: 1.35;
  animation: annotate-toast-in var(--an-dur-panel) var(--an-ease-out) both;
}
/* A subtle gradient hairline along the top edge. */
.annotate-hint::before {
  content: '';
  position: absolute;
  top: 0;
  left: 16px;
  right: 16px;
  height: 2px;
  border-radius: var(--an-r-pill);
  background: var(--an-gradient);
  opacity: 0.9;
}
.annotate-hint-steps {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: 1 1 auto;
  flex-wrap: wrap;
}
.annotate-hint-step {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.annotate-hint-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex: none;
  border-radius: var(--an-r-pill);
  background: var(--an-accent-muted);
  color: var(--an-accent-text);
  font-size: 11px;
  font-weight: 700;
}
.annotate-hint-close {
  flex: none;
  appearance: none;
  border: none;
  margin: 0;
  padding: 0;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--an-r-md);
  background: transparent;
  color: var(--an-text-muted);
  cursor: pointer;
  transition: background-color var(--an-dur-hover) var(--an-ease-out), color var(--an-dur-hover) var(--an-ease-out);
}
.annotate-hint-close:hover { background: var(--an-accent-muted); color: var(--an-accent-text); }
.annotate-hint-close svg { width: 14px; height: 14px; }

/* ===================================================================
   Selection delete affordance (× on a selected drawing) — document-space.
   =================================================================== */
.annotate-sel-delete {
  position: absolute;
  display: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--an-r-pill);
  background: var(--an-gradient);
  color: var(--an-on-accent);
  cursor: pointer;
  pointer-events: auto;
  z-index: 2147483646;
  box-shadow: var(--an-shadow-sm);
  transition: transform var(--an-dur-hover) var(--an-ease-out);
}
.annotate-sel-delete:hover { transform: scale(1.08); }
.annotate-sel-delete:active { transform: scale(0.94); }
.annotate-sel-delete:focus-visible { outline: 2px solid var(--an-accent); outline-offset: 2px; }
.annotate-sel-delete svg { width: 14px; height: 14px; }

/* ===================================================================
   Inline publish/discard confirm — glassy pill with a gradient confirm.
   =================================================================== */
.annotate-confirm {
  position: fixed;
  top: 56px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px 9px 16px;
  border-radius: var(--an-r-pill);
  background: var(--an-glass);
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  color: var(--an-text-primary);
  box-shadow: var(--an-shadow-float);
  font-family: var(--an-font-sans);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.2;
  animation: annotate-toast-in var(--an-dur-enter) var(--an-ease-out) both;
}
.annotate-confirm button {
  appearance: none;
  border: none;
  margin: 0;
  padding: 6px 12px;
  border-radius: var(--an-r-md);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background var(--an-dur-hover) var(--an-ease-out),
    transform var(--an-dur-hover) var(--an-ease-out);
}
.annotate-confirm button:active { transform: scale(0.96); }
.annotate-confirm button:focus-visible { outline: 2px solid var(--an-accent); outline-offset: 2px; }
.annotate-confirm-yes {
  background: var(--an-gradient);
  color: var(--an-on-accent);
  box-shadow: 0 2px 8px -2px rgba(var(--an-accent-rgb), 0.6);
}
.annotate-confirm-yes:hover { background: var(--an-gradient-hover); }
.annotate-confirm-cancel { background: var(--an-accent-muted); color: var(--an-accent-text); }
.annotate-confirm-cancel:hover { background: var(--an-bg-subtle); }

/* ===================================================================
   Keyframes
   =================================================================== */
@keyframes annotate-rise {
  from { opacity: 0; transform: translateX(-50%) translateY(-10px); }
  to { opacity: 1; transform: translateX(-50%) translateY(0); }
}
@keyframes annotate-toast-in {
  from { opacity: 0; transform: translateX(-50%) translateY(-8px); }
  to { opacity: 1; transform: translateX(-50%) translateY(0); }
}
@keyframes annotate-pop {
  from { opacity: 0; transform: scale(0.94); }
  to { opacity: 1; transform: scale(1); }
}

/* ===================================================================
   Mode cursors — applied to the mode surfaces by index.ts.
   =================================================================== */
.annotate-cursor-draw { cursor: crosshair; }
.annotate-cursor-select { cursor: copy; }
.annotate-cursor-text { cursor: text; }

/* ===================================================================
   Reduced-motion: honor the OS setting — disable every transition/
   animation across the overlay.
   =================================================================== */
@media (prefers-reduced-motion: reduce) {
  :host *,
  :host *::before,
  :host *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
  }
  .annotate-dot { animation: none !important; }
}
`
