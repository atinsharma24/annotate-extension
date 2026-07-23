// scripts/package.mjs
// Zip the built dist/ into annotate-<version>.zip with manifest.json at the zip
// root — ready for chrome://extensions "Load unpacked" or an unlisted upload.
// Uses the already-present fflate (no `zip` CLI), so it runs on any OS.
//
// Run:  npm run package   (builds first, then zips)
import { zipSync } from 'fflate'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DIST = join(ROOT, 'dist')
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const OUT = join(ROOT, `annotate-${version}.zip`)

/** Collect dist/ into a fflate file map keyed by dist-relative path (so
 *  manifest.json lands at the zip root, not under a dist/ folder). */
function walk(dir, files = {}) {
  for (const name of readdirSync(dir)) {
    if (name === '.DS_Store') continue
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) walk(abs, files)
    else files[relative(DIST, abs)] = readFileSync(abs)
  }
  return files
}

let files
try {
  files = walk(DIST)
} catch {
  console.error('dist/ not found — run `npm run build` first.')
  process.exit(1)
}
if (!files['manifest.json']) {
  console.error('dist/manifest.json missing — the build looks incomplete.')
  process.exit(1)
}

const zipped = zipSync(files, { level: 9 })
writeFileSync(OUT, zipped)
console.log(`wrote annotate-${version}.zip (${(zipped.length / 1024).toFixed(0)} KB · ${Object.keys(files).length} files)`)
