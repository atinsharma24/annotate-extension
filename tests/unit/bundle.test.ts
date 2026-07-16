// tests/unit/bundle.test.ts
import { describe, it, expect } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { buildZip } from '../../src/background/bundle'
import type { Session } from '../../src/shared/types'

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const session: Session = {
  id: 'abc', created_at: '2026-07-13T14:30:00Z', status: 'publishing', environment: null,
  pages: [{
    // Internal id is opaque; the bundle must renumber PNG names to page-01.
    page_id: 'pmxk3f-9a2c', url: 'https://a.com', title: 'A',
    captured_at: '2026-07-13T14:31:00Z', viewport: { width: 100, height: 100, dpr: 1 },
    scroll: null, document_size: null,
    screenshot: PNG_1PX, elements: [], drawings: [],
    notes: [{ id: 'N1', attached_to: null, anchor: { x: 1, y: 1 }, text: 'hi' }],
  }],
}

describe('buildZip', () => {
  it('produces a zip with the bundle layout', () => {
    const zip = buildZip(session, '0.1.0')
    const files = unzipSync(zip)
    expect(Object.keys(files).sort()).toEqual([
      'annotations.json', 'manifest.json', 'notes.md', 'screenshots/page-01.png',
    ])
    const ann = JSON.parse(strFromU8(files['annotations.json']!))
    expect(ann.schema_version).toBe('1.3')
    expect(ann.pages[0].screenshot).toBe('screenshots/page-01.png')
    expect(files['screenshots/page-01.png']!.length).toBeGreaterThan(50) // decoded png bytes
  })

  it('omits screenshot file for uncaptured pages', () => {
    const s = structuredClone(session)
    s.pages[0]!.screenshot = null
    expect(Object.keys(unzipSync(buildZip(s, '0.1.0')))).not.toContain('screenshots/page-01.png')
  })
})
