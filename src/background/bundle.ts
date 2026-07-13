// src/background/bundle.ts
import { zipSync, strToU8, type Zippable } from 'fflate'
import type { Session } from '../shared/types'
import { buildAnnotationsJson, buildNotesMd, buildManifest, exportPageId } from '../shared/export'

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export function buildZip(session: Session, extVersion: string): Uint8Array {
  const files: Zippable = {
    'manifest.json': strToU8(buildManifest(session, extVersion)),
    'annotations.json': strToU8(buildAnnotationsJson(session)),
    'notes.md': strToU8(buildNotesMd(session)),
  }
  session.pages.forEach((p, i) => {
    if (p.screenshot) {
      // Filename uses the SAME export-time renumbering as annotations.json /
      // notes.md (shared exportPageId) so the PNG name always matches the page's
      // `screenshot` path in the JSON. PNGs are already compressed — store them
      // uncompressed (level 0).
      files[`screenshots/${exportPageId(i)}.png`] = [dataUrlToBytes(p.screenshot), { level: 0 }]
    }
  })
  return zipSync(files)
}
