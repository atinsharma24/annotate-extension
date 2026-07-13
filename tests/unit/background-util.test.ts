import { describe, it, expect } from 'vitest'
import { downloadStamp, bytesToBase64, zipToDataUrl } from '../../src/background/util'

describe('downloadStamp', () => {
  it('formats an ISO timestamp into a filename-safe stamp (colons/dots → dashes, trimmed to seconds)', () => {
    expect(downloadStamp('2026-07-13T14:30:00.000Z')).toBe('2026-07-13T14-30-00')
  })

  it('is always 19 chars (date + T + time to seconds)', () => {
    expect(downloadStamp('2026-01-02T03:04:05.678Z')).toHaveLength(19)
    expect(downloadStamp('2026-01-02T03:04:05.678Z')).toBe('2026-01-02T03-04-05')
  })
})

describe('bytesToBase64', () => {
  function roundTrip(bytes: Uint8Array): Uint8Array {
    return Uint8Array.from(atob(bytesToBase64(bytes)), (c) => c.charCodeAt(0))
  }

  it('round-trips an empty payload', () => {
    expect(bytesToBase64(new Uint8Array(0))).toBe('')
  })

  it('round-trips a small payload including edge byte values', () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 65, 66, 67])
    expect(Array.from(roundTrip(bytes))).toEqual(Array.from(bytes))
  })

  it('round-trips a >64KB random payload without call-stack overflow', () => {
    const bytes = new Uint8Array(70_003) // not a multiple of the 0x8000 chunk size
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
    const back = roundTrip(bytes)
    expect(back.length).toBe(bytes.length)
    expect(Array.from(back)).toEqual(Array.from(bytes))
  })
})

describe('zipToDataUrl', () => {
  it('prefixes the base64 zip with the application/zip data-URL header', () => {
    const bytes = new Uint8Array([80, 75, 3, 4]) // "PK\x03\x04" zip magic
    const url = zipToDataUrl(bytes)
    expect(url.startsWith('data:application/zip;base64,')).toBe(true)
    const b64 = url.slice('data:application/zip;base64,'.length)
    expect(Array.from(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).toEqual([80, 75, 3, 4])
  })
})
