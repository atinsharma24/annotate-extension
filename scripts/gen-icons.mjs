// scripts/gen-icons.mjs
// Dependency-free app-icon generator for the Annotate extension.
//
// Chrome MV3 requires raster PNG icons (SVG is not accepted for manifest.icons
// or action.default_icon), and this machine has no SVG rasterizer installed
// (rsvg/magick/inkscape/sharp/resvg all absent). Rather than add a build-time
// binary dependency, this script rasterizes the brand mark analytically —
// the indigo signature gradient on a rounded tile, a white location-pin fused
// with a faint orbit ring (per DESIGN_OVERHAUL_PLAN.md §4) — and encodes the
// pixels to PNG using only Node's built-in zlib. Deterministic and offline.
//
// Run:  node scripts/gen-icons.mjs
// Emits: src/assets/icons/icon.svg + icon-{16,32,48,128}.png
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../src/assets/icons')
mkdirSync(OUT, { recursive: true })

// --- Brand palette (light-mode signature gradient; icons read on any chrome). -
const GRAD_A = [0x6d, 0x71, 0xd8] // top-left
const GRAD_B = [0x5b, 0x5f, 0xc7] // bottom-right
const WHITE = [0xff, 0xff, 0xff]

const lerp = (a, b, t) => a + (b - a) * t
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x)

// Rounded-box signed distance (half-extent 1, corner radius r), p in [-1,1]^2.
function sdRoundBox(px, py, r) {
  const qx = Math.abs(px) - (1 - r)
  const qy = Math.abs(py) - (1 - r)
  const ax = Math.max(qx, 0)
  const ay = Math.max(qy, 0)
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r
}

// Location-pin coverage: a bulb circle fused with a tapering cone to the tip,
// with a punched hole. Coordinates normalized to [-1,1], y positive downward.
const BULB = { x: 0, y: -0.2, r: 0.46 }
const TIP_Y = 0.66
const HOLE_R = 0.17
function inPin(px, py) {
  const inBulb = Math.hypot(px - BULB.x, py - BULB.y) <= BULB.r
  let inCone = false
  if (py >= BULB.y && py <= TIP_Y) {
    const w = BULB.r * (1 - (py - BULB.y) / (TIP_Y - BULB.y)) // r → 0
    inCone = Math.abs(px - BULB.x) <= w
  }
  return inBulb || inCone
}
const inHole = (px, py) => Math.hypot(px - BULB.x, py - BULB.y) <= HOLE_R

// Faint orbit ring (an ellipse band) sitting behind the pin's base.
const ORBIT = { cx: 0, cy: 0.3, rx: 0.84, ry: 0.34, band: 0.12 }
function inOrbit(px, py) {
  const e = Math.hypot((px - ORBIT.cx) / ORBIT.rx, (py - ORBIT.cy) / ORBIT.ry)
  return Math.abs(e - 1) < ORBIT.band
}

const CORNER = 0.42 // rounded-tile radius (normalized)
const SS = 4 // supersample grid (SS×SS per pixel)

function renderPixel(cx, cy, size) {
  // Accumulate premultiplied RGBA across the supersample grid.
  let r = 0, g = 0, b = 0, a = 0
  const u = size / 2
  for (let sy = 0; sy < SS; sy++) {
    for (let sx = 0; sx < SS; sx++) {
      const fx = cx + (sx + 0.5) / SS
      const fy = cy + (sy + 0.5) / SS
      const nx = (fx - u) / u
      const ny = (fy - u) / u
      if (sdRoundBox(nx, ny, CORNER) > 0) continue // outside tile → transparent
      // Base signature gradient (135°: top-left → bottom-right).
      let col = mix(GRAD_A, GRAD_B, clamp01((nx + ny + 2) / 4))
      if (inOrbit(nx, ny) && !inPin(nx, ny)) col = mix(col, WHITE, 0.5)
      if (inPin(nx, ny) && !inHole(nx, ny)) col = WHITE
      r += col[0]; g += col[1]; b += col[2]; a += 255
    }
  }
  const n = SS * SS
  const alpha = a / n
  if (alpha === 0) return [0, 0, 0, 0]
  // Un-premultiply the color by covered-sample count so edges stay crisp.
  const covered = a / 255
  return [Math.round(r / covered), Math.round(g / covered), Math.round(b / covered), Math.round(alpha)]
}

// --- Minimal PNG (RGBA, 8-bit) encoder using zlib. ---------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  // 10..12 = compression/filter/interlace = 0
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
  }
  const idat = deflateSync(raw, { level: 9 })
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

const SIZES = [16, 32, 48, 128]
for (const size of SIZES) {
  const rgba = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = renderPixel(x, y, size)
      const i = (y * size + x) * 4
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a
    }
  }
  const png = encodePng(size, rgba)
  writeFileSync(resolve(OUT, `icon-${size}.png`), png)
  console.log(`wrote icon-${size}.png (${png.length} bytes)`)
}

// Source-of-truth SVG (the same glyph, for future re-rasterization / editing).
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" role="img" aria-label="Annotate">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6D71D8"/>
      <stop offset="1" stop-color="#5B5FC7"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#g)"/>
  <g fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="64" cy="83" rx="40" ry="16" opacity=".5"/>
    <path d="M64 30a26 26 0 0 0-26 26c0 15 26 42 26 42s26-27 26-42a26 26 0 0 0-26-26z"/>
  </g>
  <circle cx="64" cy="55" r="9" fill="#fff"/>
  <circle cx="64" cy="55" r="9" fill="url(#g)" opacity="0"/>
</svg>
`
writeFileSync(resolve(OUT, 'icon.svg'), svg)
console.log('wrote icon.svg')
