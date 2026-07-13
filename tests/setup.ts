import { vi } from 'vitest'

const store = new Map<string, unknown>()

globalThis.chrome = {
  storage: {
    local: {
      get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
      set: vi.fn(async (obj: Record<string, unknown>) => {
        Object.entries(obj).forEach(([k, v]) => store.set(k, v))
      }),
      remove: vi.fn(async (key: string) => void store.delete(key)),
    },
  },
  runtime: { sendMessage: vi.fn(), onMessage: { addListener: vi.fn() } },
} as unknown as typeof chrome

export function __resetChromeStore() { store.clear() }
