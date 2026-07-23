// Cohesive line-icon set drawn in Phosphor's idiom (stroke 1.75, currentColor)
// so the extension chrome and the Orbiter intake widget share one icon language.
// Every icon is a self-contained <svg> string on a 24×24 grid; color flows from
// the caller via `currentColor`, size defaults to 20px and is overridable.
//
// These are inline SVGs (no runtime, no dependency) so they tree-shake cleanly
// and render inside the closed shadow root without a web font.

export type IconName =
  | 'browse'
  | 'draw'
  | 'select'
  | 'text'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'highlight'
  | 'pen'
  | 'undo'
  | 'panel'
  | 'minimize'
  | 'publish'
  | 'send'
  | 'discard'
  | 'sun'
  | 'moon'
  | 'brand'
  | 'x'
  | 'check'
  | 'circle-dashed'
  | 'camera'
  | 'download'
  | 'warning'
  | 'clock'
  | 'link'
  | 'sparkle'

// Inner markup for each icon (paths/shapes only). `fill="none"` + a rounded
// stroke are applied by the wrapper, so shapes stay crisp at any size.
const PATHS: Record<IconName, string> = {
  browse: '<path d="M5 4.2 8.4 20.5 10.8 13.6 17.6 13 Z" transform="translate(0.2 0)"/>',
  draw:
    '<path d="M16.3 4.4 19.6 7.7 9 18.3 5 19.4 6.1 15.4 Z"/><path d="M14.4 6.3 17.7 9.6"/>',
  select:
    '<circle cx="12" cy="12" r="7"/><path d="M12 2.6 V5.6 M12 18.4 V21.4 M2.6 12 H5.6 M18.4 12 H21.4"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  text:
    '<path d="M5.5 4.5 H14 L18.5 9 V18.4 a1 1 0 0 1 -1 1 H5.5 a1 1 0 0 1 -1 -1 V5.5 a1 1 0 0 1 1 -1 Z"/><path d="M14 4.5 V9 H18.5"/>',
  rect: '<rect x="4.5" y="6.5" width="15" height="11" rx="1.8"/>',
  ellipse: '<circle cx="12" cy="12" r="7.5"/>',
  arrow: '<path d="M7 17 L17 7"/><path d="M9.2 7 H17 V14.8"/>',
  highlight:
    '<path d="M4.5 19.5 h4 l9 -9 -4 -4 -9 9 Z"/><path d="M4.5 19.5 h4"/><path d="M13.5 6.5 l2 -2 a1.5 1.5 0 0 1 2.1 0 l1.9 1.9 a1.5 1.5 0 0 1 0 2.1 l-2 2"/>',
  pen: '<path d="M3.5 14.8 C5.8 9.4 8.4 9.2 10 13 C11.6 16.8 14.2 16.6 15.4 12.4 C16.2 9.6 18 9 20.5 10.2"/>',
  undo:
    '<path d="M8 7.5 L4.4 11.2 L8 14.8"/><path d="M4.4 11.2 H14.5 a4.6 4.6 0 0 1 0 9.2 H10.5"/>',
  panel: '<rect x="4.5" y="5" width="15" height="14" rx="2.2"/><path d="M10 5 V19"/>',
  minimize: '<path d="M6 12 H18"/>',
  publish: '<path d="M20 4 3.6 10.8 10.3 13.4 12.9 20 Z"/><path d="M20 4 10.3 13.4"/>',
  send: '<path d="M20 4 3.6 10.8 10.3 13.4 12.9 20 Z"/><path d="M20 4 10.3 13.4"/>',
  discard:
    '<path d="M5 7 H19"/><path d="M9 7 V5.3 a1 1 0 0 1 1 -1 H14 a1 1 0 0 1 1 1 V7"/><path d="M6.7 7 7.5 19 a1 1 0 0 0 1 0.9 H15 a1 1 0 0 0 1 -0.9 L17.3 7"/><path d="M10 11 V16 M14 11 V16"/>',
  sun:
    '<circle cx="12" cy="12" r="3.8"/><path d="M12 2.6 V5 M12 19 V21.4 M4.4 4.4 6.1 6.1 M17.9 17.9 19.6 19.6 M2.6 12 H5 M19 12 H21.4 M4.4 19.6 6.1 17.9 M17.9 6.1 19.6 4.4"/>',
  moon: '<path d="M20 14.6 A8 8 0 1 1 9.4 4 A6.2 6.2 0 0 0 20 14.6 Z"/>',
  brand:
    '<ellipse cx="12" cy="13" rx="8.6" ry="4" transform="rotate(-24 12 13)"/><path d="M12 3.4 a5 5 0 0 0 -5 5 c0 3.6 5 9.1 5 9.1 s5 -5.5 5 -9.1 a5 5 0 0 0 -5 -5 Z"/><circle cx="12" cy="8.4" r="1.7"/>',
  x: '<path d="M6.6 6.6 17.4 17.4 M17.4 6.6 6.6 17.4"/>',
  check: '<path d="M5 12.5 10 17.5 19 6.5"/>',
  'circle-dashed': '<circle cx="12" cy="12" r="7.5" stroke-dasharray="2.6 3"/>',
  camera:
    '<path d="M4.5 8.6 h3 l1.5 -2 h6 l1.5 2 h3 a1 1 0 0 1 1 1 V18 a1 1 0 0 1 -1 1 H4.5 a1 1 0 0 1 -1 -1 V9.6 a1 1 0 0 1 1 -1 Z"/><circle cx="12" cy="13" r="3.1"/>',
  download: '<path d="M12 4 V14 M8 10.3 12 14.3 16 10.3"/><path d="M5 18.5 H19"/>',
  warning: '<path d="M12 4.4 20.6 19 3.4 19 Z"/><path d="M12 10 V14 M12 16.6 V16.8"/>',
  clock: '<circle cx="12" cy="12" r="7.5"/><path d="M12 7.8 V12 L15 14"/>',
  link:
    '<path d="M9.5 14.5 14.5 9.5"/><path d="M8 11 6 13 a3.2 3.2 0 0 0 4.5 4.5 L12.5 15.5"/><path d="M16 13 18 11 a3.2 3.2 0 0 0 -4.5 -4.5 L11.5 8.5"/>',
  sparkle:
    '<path d="M12 4 13.6 9.4 19 11 13.6 12.6 12 18 10.4 12.6 5 11 10.4 9.4 Z"/>',
}

interface IconOpts {
  size?: number
  /** Extra class applied to the <svg> (e.g. for CSS-driven transitions). */
  className?: string
}

/** Return a self-contained <svg> string for `name`. Safe to assign to innerHTML
 *  (all inputs are static, no interpolation of untrusted data). */
export function icon(name: IconName, opts: IconOpts = {}): string {
  const size = opts.size ?? 20
  const cls = opts.className ? ` class="${opts.className}"` : ''
  return (
    `<svg${cls} viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" ` +
    `stroke="currentColor" stroke-width="1.75" stroke-linecap="round" ` +
    `stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`
  )
}

/** Build a <span> wrapper carrying the icon, for imperative DOM assembly. */
export function iconEl(name: IconName, opts: IconOpts = {}): HTMLSpanElement {
  const span = document.createElement('span')
  span.className = 'an-ico'
  span.setAttribute('aria-hidden', 'true')
  span.innerHTML = icon(name, opts)
  return span
}
