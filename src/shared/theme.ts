// Unified design-token layer for the Annotate extension. Single source of truth
// for the whole surface: it emits the light+dark CSS custom-property blocks that
// every stylesheet (OVERLAY_CSS, PANEL_CSS, popup/options) consumes via
// `var(--an-*)`, AND exports the raw values as TS constants for the imperative,
// inline-styled bits that cannot use a CSS variable — the draw canvas (Canvas2D
// needs a real color string), pins, note tints and priority chips.
//
// Values mirror Orbiter's brand tokens (src/app/globals.css) so the extension
// chrome and the in-Orbiter intake widget read as siblings. Nothing here invents
// a color outside that palette.

export type ThemePref = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

/** Resolve a stored preference against the OS setting. */
export function resolveTheme(pref: ThemePref, prefersDark: boolean): ResolvedTheme {
  if (pref === 'light') return 'light'
  if (pref === 'dark') return 'dark'
  return prefersDark ? 'dark' : 'light'
}

/** True when the OS currently prefers a dark scheme (guarded for headless). */
export function prefersDark(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Raw constants for imperative / canvas use.
// Kept lower-case hex so values round-trip predictably through inline styles.
// ---------------------------------------------------------------------------

/** Priority palette — adopts Orbiter's exact tokens (P1 orange / P2 indigo /
 *  P3 gray). Red is reserved for critical/escalated, never a normal priority. */
export const PRIORITY_COLORS: Record<1 | 2 | 3, string> = {
  1: '#d97a0b',
  2: '#5b5fc7',
  3: '#71717f',
}

/** Annotation ink swatches (kept vivid, legible on both themes). */
export const DRAW_COLORS: ReadonlyArray<{ value: string; name: string }> = [
  { value: '#ef4444', name: 'Red' },
  { value: '#3b82f6', name: 'Blue' },
  { value: '#22a565', name: 'Green' },
  { value: '#f59e0b', name: 'Amber' },
]
export const DRAW_DEFAULT_COLOR = '#ef4444'
export const HIGHLIGHT_FILL = 'rgba(245,209,74,0.38)'

/** Accent + info inks for imperative DOM/canvas bits (pins, hover, selection). */
export const INK = {
  accent: '#5b5fc7',
  accentText: '#4248a6',
  info: '#3178b9',
  /** Draw-selection dashed outline + selection delete affordance. */
  selection: '#3178b9',
  textInverse: '#ffffff',
  /** White halos so a colored pin/hover outline reads on any page background
   *  (these ride over arbitrary page pixels, so they stay white in both themes). */
  haloStrong: 'rgba(255, 255, 255, 0.9)',
  haloSoft: 'rgba(255, 255, 255, 0.6)',
} as const

// ---------------------------------------------------------------------------
// CSS custom-property blocks.
// ---------------------------------------------------------------------------

// Theme-invariant tokens (radius / motion / fonts): declared once in the light
// block and inherited by the dark block.
const BASE: Record<string, string> = {
  'on-accent': '#ffffff',
  'r-sm': '4px',
  'r-md': '6px',
  'r-lg': '8px',
  'r-xl': '12px',
  'r-pill': '999px',
  'ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)',
  'ease-in-out': 'cubic-bezier(0.4, 0, 0.2, 1)',
  'dur-hover': '120ms',
  'dur-enter': '180ms',
  'dur-panel': '220ms',
  'font-sans':
    "'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  'font-mono': "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
  // Draw inks exposed as vars too (used by CSS swatch surfaces).
  'draw-red': '#ef4444',
  'draw-blue': '#3b82f6',
  'draw-green': '#22a565',
  'draw-amber': '#f59e0b',
  // Accent glow triplet + canonical primary-button shadow. Theme-invariant on
  // purpose: the indigo glow rides the same #5b5fc7 (91,95,199) in both light and
  // dark today, so declaring it once (inherited by the dark selector) keeps every
  // `rgba(var(--an-accent-rgb), α)` and `var(--an-shadow-accent)` pixel-identical
  // to the literals they replaced.
  'accent-rgb': '91, 95, 199',
  'shadow-accent': '0 2px 8px -2px rgba(var(--an-accent-rgb), 0.55)',
  // Neutral darkening tint (swatch inset ring, note-delete hover) — one black-12
  // value shared by the few stray inline neutrals.
  'tint-dark': 'rgba(0, 0, 0, 0.12)',
}

const LIGHT: Record<string, string> = {
  accent: '#5b5fc7',
  'accent-hover': '#4e52b0',
  'accent-muted': '#e8e9f5',
  'accent-text': '#4248a6',
  gradient: 'linear-gradient(135deg, #6d71d8, #5b5fc7)',
  'gradient-hover': 'linear-gradient(135deg, #5b5fc7, #4e52b0)',

  'bg-page': '#fafafa',
  'bg-surface': '#ffffff',
  'bg-elevated': '#ffffff',
  'bg-subtle': '#f4f4f5',
  'bg-overlay': 'rgba(0, 0, 0, 0.45)',
  glass: 'rgba(255, 255, 255, 0.78)',
  'glass-strong': 'rgba(255, 255, 255, 0.9)',

  'text-primary': '#1c1c22',
  'text-secondary': '#2f2f38',
  'text-muted': '#3f3f4a',
  'text-inverse': '#fafafa',

  'border-subtle': '#ebebef',
  'border-default': '#dddde3',
  'border-strong': '#c2c2cc',

  success: '#2e7d57',
  'success-muted': 'rgba(46, 125, 87, 0.12)',
  warning: '#b5850b',
  'warning-muted': 'rgba(181, 133, 11, 0.12)',
  error: '#c93b3b',
  'error-muted': 'rgba(201, 59, 59, 0.12)',
  info: '#3178b9',
  'info-muted': 'rgba(49, 120, 185, 0.12)',

  p1: '#d97a0b',
  p2: '#5b5fc7',
  p3: '#71717f',

  'note-bg': '#fffbeb',
  'note-border': '#efe3b0',
  'note-text': '#3a3220',

  'shadow-xs': '0 1px 2px rgba(20, 20, 40, 0.06)',
  'shadow-sm': '0 1px 3px rgba(20, 20, 40, 0.10), 0 1px 2px rgba(20, 20, 40, 0.06)',
  'shadow-md': '0 4px 12px -2px rgba(20, 20, 40, 0.12), 0 2px 6px -2px rgba(20, 20, 40, 0.08)',
  'shadow-lg': '0 12px 32px -8px rgba(20, 20, 40, 0.20), 0 4px 12px -4px rgba(20, 20, 40, 0.12)',
  'shadow-float':
    '0 8px 28px -6px rgba(20, 20, 40, 0.28), 0 2px 8px -2px rgba(20, 20, 40, 0.16), 0 0 0 1px rgba(20, 20, 40, 0.06)',
}

const DARK: Record<string, string> = {
  accent: '#7578d9',
  'accent-hover': '#8487e0',
  'accent-muted': '#1e1e30',
  'accent-text': '#9598e5',
  gradient: 'linear-gradient(135deg, #8487e0, #7578d9)',
  'gradient-hover': 'linear-gradient(135deg, #9295ea, #8487e0)',

  'bg-page': '#101012',
  'bg-surface': '#18181b',
  'bg-elevated': '#1f1f24',
  'bg-subtle': '#1f1f24',
  'bg-overlay': 'rgba(0, 0, 0, 0.60)',
  glass: 'rgba(24, 24, 27, 0.78)',
  'glass-strong': 'rgba(24, 24, 27, 0.92)',

  'text-primary': '#f0f0f3',
  'text-secondary': '#dcdce4',
  'text-muted': '#c5c5cf',
  'text-inverse': '#1c1c22',

  'border-subtle': '#222228',
  'border-default': '#2c2c34',
  'border-strong': '#3c3c46',

  success: '#3ba874',
  'success-muted': 'rgba(59, 168, 116, 0.16)',
  warning: '#d4a030',
  'warning-muted': 'rgba(212, 160, 48, 0.16)',
  error: '#e05555',
  'error-muted': 'rgba(224, 85, 85, 0.16)',
  info: '#4a9ada',
  'info-muted': 'rgba(74, 154, 218, 0.16)',

  p1: '#e0a030',
  p2: '#7578d9',
  p3: '#8a8a96',

  'note-bg': '#2a2616',
  'note-border': '#4a4325',
  'note-text': '#efe6c8',

  'shadow-xs': '0 1px 2px rgba(0, 0, 0, 0.4)',
  'shadow-sm': '0 1px 3px rgba(0, 0, 0, 0.5), 0 1px 2px rgba(0, 0, 0, 0.4)',
  'shadow-md': '0 4px 14px -2px rgba(0, 0, 0, 0.55), 0 2px 6px -2px rgba(0, 0, 0, 0.4)',
  'shadow-lg': '0 14px 38px -8px rgba(0, 0, 0, 0.7), 0 4px 12px -4px rgba(0, 0, 0, 0.5)',
  'shadow-float':
    '0 10px 34px -6px rgba(0, 0, 0, 0.6), 0 3px 10px -2px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(120, 120, 217, 0.14)',
}

function declare(vars: Record<string, string>): string {
  return Object.entries(vars)
    .map(([k, v]) => `  --an-${k}: ${v};`)
    .join('\n')
}

/**
 * Emit the light + dark custom-property blocks. `scope: 'host'` targets a shadow
 * root (`:host` / `:host([data-theme='dark'])`) for the overlay; `scope: 'root'`
 * targets a normal document (`:root` / `:root[data-theme='dark']`) for the popup
 * and options pages. The dark selector wins only when `data-theme='dark'` is set
 * on the host/root by the theme runtime (system-resolved or manual).
 */
export function themeCss(scope: 'host' | 'root'): string {
  const lightSel = scope === 'host' ? ':host' : ':root'
  const darkSel = scope === 'host' ? ":host([data-theme='dark'])" : ":root[data-theme='dark']"
  return (
    `${lightSel} {\n${declare({ ...BASE, ...LIGHT })}\n}\n` + `${darkSel} {\n${declare(DARK)}\n}`
  )
}

/** Set data-theme on a document root (popup/options) from a stored preference. */
export function applyDocumentTheme(pref: ThemePref): void {
  document.documentElement.dataset['theme'] = resolveTheme(pref, prefersDark())
}

/**
 * Apply the theme to the document root (popup/options) and keep it live: while the
 * preference is 'system', re-resolve on OS light/dark changes. Returns an unbind
 * function (a no-op where `matchMedia` is unavailable or the pref is fixed).
 * Callers re-invoke on preference change, unbinding the previous watcher first.
 */
export function watchDocumentTheme(pref: ThemePref): () => void {
  applyDocumentTheme(pref)
  if (pref !== 'system' || typeof matchMedia !== 'function') return () => {}
  const mql = matchMedia('(prefers-color-scheme: dark)')
  const onChange = (): void => applyDocumentTheme('system')
  mql.addEventListener?.('change', onChange)
  return () => mql.removeEventListener?.('change', onChange)
}
