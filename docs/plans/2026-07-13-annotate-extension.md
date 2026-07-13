# Annotate Chrome Extension Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build v1 of "Annotate" — a Manifest V3 Chrome extension that captures visual UI feedback (draw / element select / text notes) across a multi-page session and publishes a local zip bundle (`annotations.json` + screenshots + `notes.md`) consumable by Claude Code.

**Architecture:** Content script owns a closed-Shadow-DOM overlay (toolbar, canvas, highlights, notes) and all current-page annotation state; a stateless background service worker handles `captureVisibleTab`, fflate zip assembly, and `chrome.downloads`; session state lives in `chrome.storage.local` (single active session). See design doc: `docs/plans/2026-07-13-annotate-extension-design.md` — read it before starting.

**Tech Stack:** TypeScript (strict), Vite + @crxjs/vite-plugin, `@medv/finder` (selectors), `fflate` (zip), Vitest + happy-dom (unit/integration), Playwright (E2E).

**Conventions for all tasks:**
- TDD: failing test → verify fail → implement → verify pass → commit. UI-only tasks that can't be unit-tested get a manual-verification step instead (load extension via `npm run build` + chrome://extensions "Load unpacked" on `dist/`).
- Pure logic goes in importable modules under `src/shared/` or `src/content/lib/` so it's testable without a browser.
- Commit after every task minimum; commit message prefixes: `feat:`, `test:`, `chore:`.

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `.gitignore`, `src/manifest.ts`, `src/background/index.ts` (stub), `src/content/index.ts` (stub), `src/popup/index.html`, `src/popup/main.ts` (stub)

**Step 1: Init package and install dependencies**

```bash
npm init -y
npm i -D typescript vite @crxjs/vite-plugin vitest happy-dom @types/chrome playwright @playwright/test
npm i @medv/finder fflate
```

**Step 2: Write configs**

`tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "types": ["chrome", "vite/client"],
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src", "tests"]
}
```

`vite.config.ts`:
```ts
import { defineConfig } from 'vite'
import { crx } from '@crxjs/vite-plugin'
import manifest from './src/manifest'

export default defineConfig({
  plugins: [crx({ manifest })],
})
```

`src/manifest.ts`:
```ts
import { defineManifest } from '@crxjs/vite-plugin'

export default defineManifest({
  manifest_version: 3,
  name: 'Annotate',
  version: '0.1.0',
  description: 'Turn visual UI feedback into structured, AI-readable bundles.',
  permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'downloads', 'tabs'],
  host_permissions: ['<all_urls>'],
  action: { default_popup: 'src/popup/index.html' },
  background: { service_worker: 'src/background/index.ts', type: 'module' },
  icons: {},
})
```

Note: no static `content_scripts` entry — the content script is injected on demand via `chrome.scripting.executeScript` (design §1). Add to `vite.config.ts` `build.rollupOptions.input` if CRXJS doesn't pick it up: CRXJS bundles dynamically-injected scripts when listed under `web_accessible_resources`; simplest reliable approach is:

```ts
// in manifest.ts
web_accessible_resources: [
  { resources: ['src/content/index.ts'], matches: ['<all_urls>'] },
],
```

`vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'happy-dom',
    setupFiles: ['tests/setup.ts'],
  },
})
```

`tests/setup.ts` (chrome API stub for unit tests):
```ts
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
```

`.gitignore`: `node_modules/`, `dist/`, `*.zip`, `.DS_Store`

Stubs: `src/background/index.ts` → `console.log('annotate bg')`; `src/content/index.ts` → `console.log('annotate cs')`; `src/popup/index.html` → minimal html loading `main.ts`.

Add scripts to `package.json`: `"dev": "vite"`, `"build": "vite build"`, `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`.

**Step 3: Verify**

Run: `npm run build && npm run typecheck && npm test`
Expected: `dist/` produced with `manifest.json`; typecheck clean; vitest reports "no test files found" (exit 0 — add `--passWithNoTests` to the test script).

**Step 4: Commit**

```bash
git add -A && git commit -m "chore: scaffold MV3 extension with Vite+CRXJS, Vitest, TS strict"
```

---

### Task 2: Shared types & message protocol

**Files:**
- Create: `src/shared/types.ts`
- Test: none (types only; enforced by typecheck) — but downstream tasks import these, so get them right now.

**Step 1: Write the types** — this is the PRD schema §7.4 as TypeScript, plus the message protocol:

```ts
// src/shared/types.ts
export interface BBox { x: number; y: number; w: number; h: number }

export interface PinnedElement {
  id: string                      // "E1"
  selector: string
  tag: string
  element_id: string | null
  classes: string[]
  bbox_viewport: BBox
  bbox_document: BBox
  text_excerpt: string            // first ~120 chars of innerText
  computed_css: Record<string, string>
  parent_layout: Record<string, string>
  stale?: boolean
}

export interface Drawing {
  id: string                      // "D1"
  type: 'pen' | 'arrow'
  color: string
  points: [number, number][]      // document coordinates
}

export interface Note {
  id: string                      // "N1"
  attached_to: string | null      // element id or null
  anchor?: { x: number; y: number } // document coords, floating notes only
  text: string
}

export interface PageEntry {
  page_id: string                 // "page-01"
  url: string
  title: string
  captured_at: string | null      // null until Capture
  viewport: { width: number; height: number; dpr: number } | null
  screenshot: string | null       // "screenshots/page-01.png" in export; data-URL in storage
  elements: PinnedElement[]
  drawings: Drawing[]
  notes: Note[]
}

export interface Session {
  id: string
  created_at: string
  status: 'active' | 'publishing'
  pages: PageEntry[]
}

export type Msg =
  | { kind: 'CAPTURE_PAGE'; pageId: string }
  | { kind: 'PUBLISH' }
  | { kind: 'DISCARD' }
  | { kind: 'SESSION_STATUS' }

export type MsgResponse =
  | { ok: true; data?: unknown }
  | { ok: false; error: string }
```

**Step 2: Verify** — Run: `npm run typecheck` → clean.

**Step 3: Commit** — `git add -A && git commit -m "feat: shared session/annotation types and message protocol"`

---

### Task 3: Coordinate math

**Files:**
- Create: `src/shared/coords.ts`
- Test: `tests/unit/coords.test.ts`

**Step 1: Write the failing test**

```ts
// tests/unit/coords.test.ts
import { describe, it, expect } from 'vitest'
import { docToViewport, viewportToDoc, isInViewport } from '../../src/shared/coords'

describe('coords', () => {
  const scroll = { x: 0, y: 1200 }
  const vp = { width: 1440, height: 900 }

  it('converts document point to viewport point', () => {
    expect(docToViewport({ x: 100, y: 1500 }, scroll)).toEqual({ x: 100, y: 300 })
  })

  it('converts viewport point to document point', () => {
    expect(viewportToDoc({ x: 100, y: 300 }, scroll)).toEqual({ x: 100, y: 1500 })
  })

  it('detects a bbox fully inside the viewport', () => {
    expect(isInViewport({ x: 10, y: 1250, w: 50, h: 50 }, scroll, vp)).toBe(true)
  })

  it('detects a bbox above the viewport', () => {
    expect(isInViewport({ x: 10, y: 100, w: 50, h: 50 }, scroll, vp)).toBe(false)
  })

  it('treats partially visible bboxes as visible', () => {
    expect(isInViewport({ x: 10, y: 1150, w: 50, h: 100 }, scroll, vp)).toBe(true)
  })
})
```

**Step 2: Run to verify failure** — `npx vitest run tests/unit/coords.test.ts` → FAIL (module not found).

**Step 3: Implement**

```ts
// src/shared/coords.ts
import type { BBox } from './types'

export interface Point { x: number; y: number }
export interface Scroll { x: number; y: number }
export interface Viewport { width: number; height: number }

export const docToViewport = (p: Point, s: Scroll): Point => ({ x: p.x - s.x, y: p.y - s.y })
export const viewportToDoc = (p: Point, s: Scroll): Point => ({ x: p.x + s.x, y: p.y + s.y })

export function isInViewport(b: BBox, s: Scroll, vp: Viewport): boolean {
  return b.x + b.w > s.x && b.x < s.x + vp.width && b.y + b.h > s.y && b.y < s.y + vp.height
}
```

**Step 4: Verify pass** — `npx vitest run tests/unit/coords.test.ts` → PASS (5 tests).

**Step 5: Commit** — `git commit -am "feat: coordinate math (document/viewport conversion, visibility)"`

---

### Task 4: Hashed-class & unstable-id detector

**Files:**
- Create: `src/content/lib/stability.ts`
- Test: `tests/unit/stability.test.ts`

This implements design §4: reject machine-generated ids/classes so selectors survive rebuilds.

**Step 1: Write the failing test**

```ts
// tests/unit/stability.test.ts
import { describe, it, expect } from 'vitest'
import { isStableClass, isStableId } from '../../src/content/lib/stability'

describe('isStableClass', () => {
  it.each(['cta', 'pricing-card', 'btn-primary', 'nav__item', 'text-red-500'])(
    'accepts semantic/utility class %s', (c) => expect(isStableClass(c)).toBe(true))

  it.each(['css-1x2y3z', '_button_x8f2k_1', 'sc-bdVaJa', 'jsx-2903486213', 'emotion-0',
           'MuiButton-root-x9d2f1', 'svelte-1a2b3c'])(
    'rejects hashed class %s', (c) => expect(isStableClass(c)).toBe(false))
})

describe('isStableId', () => {
  it.each(['main-nav', 'pricing', 'submit-button'])(
    'accepts semantic id %s', (id) => expect(isStableId(id)).toBe(true))

  it.each(['ember123', 'radix-:r1:', ':r5:', 'react-select-2-input', 'downshift-0-item-3',
           'a1b2c3d4e5f6'])(
    'rejects generated id %s', (id) => expect(isStableId(id)).toBe(false))
})
```

**Step 2: Verify fail** — `npx vitest run tests/unit/stability.test.ts` → FAIL.

**Step 3: Implement**

```ts
// src/content/lib/stability.ts

// Framework hash prefixes/patterns for CSS-in-JS, CSS modules, scoped styles.
const HASHED_CLASS = [
  /^css-[a-z0-9]+$/i,          // emotion/chakra
  /^sc-[a-zA-Z]+$/,            // styled-components
  /^jsx-\d+$/,                 // styled-jsx
  /^emotion-\d+$/,
  /^svelte-[a-z0-9]+$/,
  /^_.+_[a-z0-9]{4,}(_\d+)?$/, // CSS modules: _button_x8f2k_1
  /-[a-z0-9]{6,}$/i,           // trailing hash: MuiButton-root-x9d2f1
]

const GENERATED_ID = [
  /^ember\d+$/,
  /:r[0-9a-z]*:/,              // React useId
  /^(react|downshift|headlessui)-/,
  /^radix-/,
]

// High-entropy token: long, mixes letters+digits, no separators — likely a hash.
function looksHighEntropy(s: string): boolean {
  return s.length >= 8 && !/[-_]/.test(s) && /\d/.test(s) && /[a-z]/i.test(s)
}

export function isStableClass(c: string): boolean {
  return !HASHED_CLASS.some((re) => re.test(c)) && !looksHighEntropy(c)
}

export function isStableId(id: string): boolean {
  return !GENERATED_ID.some((re) => re.test(id)) && !looksHighEntropy(id)
}
```

**Step 4: Verify pass** — `npx vitest run tests/unit/stability.test.ts` → PASS. If a specific fixture string fails, tighten the regex — the test list is the spec.

**Step 5: Commit** — `git commit -am "feat: hashed-class and generated-id stability detector"`

---

### Task 5: Selector engine

**Files:**
- Create: `src/content/lib/selector.ts`
- Test: `tests/unit/selector.test.ts`

Design §4 cascade: stable id → data-attr → `@medv/finder` (with stable-class filter) → nth-child fallback. **Every result is verified** (`querySelectorAll` returns exactly the target) before being returned.

**Step 1: Write the failing test** (happy-dom provides `document`):

```ts
// tests/unit/selector.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { generateSelector } from '../../src/content/lib/selector'

function mount(html: string): void { document.body.innerHTML = html }
const $ = (s: string) => document.querySelector(s)!

describe('generateSelector', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('prefers a stable id', () => {
    mount('<button id="submit-button" class="css-1x2y3z">Go</button>')
    const el = $('button')
    const sel = generateSelector(el)
    expect(sel).toBe('#submit-button')
    expect(document.querySelectorAll(sel)).toHaveLength(1)
  })

  it('skips generated ids and falls through', () => {
    mount('<div><button id="ember123" data-testid="cta">Go</button></div>')
    expect(generateSelector($('button'))).toBe('[data-testid="cta"]')
  })

  it('prefers data-testid over classes', () => {
    mount('<button data-testid="cta" class="btn btn-primary">Go</button>')
    expect(generateSelector($('button'))).toBe('[data-testid="cta"]')
  })

  it('uses stable classes, never hashed ones', () => {
    mount(`<div><button class="css-9k2f cta">A</button><button class="css-9k2f other">B</button></div>`)
    const sel = generateSelector($('button.cta'))
    expect(sel).not.toContain('css-9k2f')
    expect(document.querySelectorAll(sel)).toHaveLength(1)
    expect(document.querySelector(sel)).toBe($('button.cta'))
  })

  it('falls back to structural path when nothing is stable', () => {
    mount(`<ul><li class="css-a1b2">one</li><li class="css-a1b2">two</li></ul>`)
    const target = document.querySelectorAll('li')[1]!
    const sel = generateSelector(target)
    expect(document.querySelectorAll(sel)).toHaveLength(1)
    expect(document.querySelector(sel)).toBe(target)
  })

  it('always returns a selector that uniquely resolves to the element', () => {
    mount(`<main><section><div><p>a</p><p>b</p><p>c</p></div></section></main>`)
    for (const p of document.querySelectorAll('p')) {
      const sel = generateSelector(p)
      expect(document.querySelectorAll(sel)).toHaveLength(1)
      expect(document.querySelector(sel)).toBe(p)
    }
  })

  it('throws when asked to describe an extension overlay node', () => {
    mount(`<div data-annotate-root><button>x</button></div>`)
    expect(() => generateSelector($('button'))).toThrow()
  })
})
```

**Step 2: Verify fail** — `npx vitest run tests/unit/selector.test.ts` → FAIL.

**Step 3: Implement**

```ts
// src/content/lib/selector.ts
import { finder } from '@medv/finder'
import { isStableClass, isStableId } from './stability'

const DATA_ATTRS = ['data-testid', 'data-test', 'data-cy']
const OVERLAY_ATTR = 'data-annotate-root'

function resolvesUniquely(sel: string, el: Element): boolean {
  try {
    const found = el.ownerDocument.querySelectorAll(sel)
    return found.length === 1 && found[0] === el
  } catch { return false }
}

function cssEscape(v: string): string {
  return (globalThis.CSS?.escape ?? ((s: string) => s.replace(/(["\\])/g, '\\$1')))(v)
}

export function generateSelector(el: Element): string {
  if (el.closest(`[${OVERLAY_ATTR}]`)) {
    throw new Error('Refusing to generate selector for extension overlay node')
  }

  // 1. Stable id
  if (el.id && isStableId(el.id)) {
    const sel = `#${cssEscape(el.id)}`
    if (resolvesUniquely(sel, el)) return sel
  }

  // 2. Stable data attributes (known test attrs first, then any data-*)
  const attrs = [...DATA_ATTRS, ...el.getAttributeNames().filter(
    (a) => a.startsWith('data-') && !DATA_ATTRS.includes(a) && a !== OVERLAY_ATTR)]
  for (const attr of attrs) {
    const v = el.getAttribute(attr)
    if (v) {
      const sel = `[${attr}="${cssEscape(v)}"]`
      if (resolvesUniquely(sel, el)) return sel
    }
  }

  // 3. finder with stability filters
  try {
    const sel = finder(el, {
      idName: isStableId,
      className: isStableClass,
      attr: (name) => name.startsWith('data-') && name !== OVERLAY_ATTR,
    })
    if (resolvesUniquely(sel, el)) return sel
  } catch { /* fall through */ }

  // 4. Absolute fallback: nth-child path from body — always resolves.
  const path: string[] = []
  let node: Element | null = el
  while (node && node !== el.ownerDocument.body) {
    const parent: Element | null = node.parentElement
    const idx = parent ? Array.from(parent.children).indexOf(node) + 1 : 1
    path.unshift(`${node.tagName.toLowerCase()}:nth-child(${idx})`)
    node = parent
  }
  return `body > ${path.join(' > ')}`
}
```

**Step 4: Verify pass** — `npx vitest run tests/unit/selector.test.ts` → PASS. Note: if `@medv/finder`'s option names differ in the installed major version (`idName`/`className`/`attr` vs newer API), check `node_modules/@medv/finder/README.md` and adapt — the tests are the contract, not the option names.

**Step 5: Commit** — `git commit -am "feat: selector engine with stability cascade and verification"`

---

### Task 6: Element metadata capture (curated CSS + parent layout + bboxes)

**Files:**
- Create: `src/content/lib/inspect.ts`
- Test: `tests/unit/inspect.test.ts`

**Step 1: Write the failing test**

```ts
// tests/unit/inspect.test.ts
import { describe, it, expect } from 'vitest'
import { captureElement } from '../../src/content/lib/inspect'

describe('captureElement', () => {
  it('captures tag, id, classes, text excerpt, and curated css', () => {
    document.body.innerHTML =
      `<div style="display:flex;gap:8px"><button id="cta" class="btn primary">Start free trial now</button></div>`
    const el = document.querySelector('button')!
    const meta = captureElement(el, 'E1')
    expect(meta.id).toBe('E1')
    expect(meta.tag).toBe('button')
    expect(meta.element_id).toBe('cta')
    expect(meta.classes).toEqual(['btn', 'primary'])
    expect(meta.text_excerpt).toBe('Start free trial now')
    expect(meta.selector).toBe('#cta')
    expect(Object.keys(meta.computed_css)).toEqual(expect.arrayContaining(
      ['display', 'position', 'margin', 'padding', 'font-size', 'color', 'background-color']))
    expect(meta.parent_layout['display']).toBe('flex')
  })

  it('truncates text excerpt to 120 chars', () => {
    document.body.innerHTML = `<p>${'x'.repeat(300)}</p>`
    const meta = captureElement(document.querySelector('p')!, 'E1')
    expect(meta.text_excerpt).toHaveLength(120)
  })
})
```

**Step 2: Verify fail** — FAIL (module not found).

**Step 3: Implement**

```ts
// src/content/lib/inspect.ts
import type { PinnedElement, BBox } from '../../shared/types'
import { generateSelector } from './selector'

const CURATED = ['display', 'position', 'width', 'height', 'margin', 'padding',
  'font-size', 'font-weight', 'color', 'background-color', 'z-index', 'overflow',
  'flex', 'flex-grow', 'flex-shrink', 'flex-basis'] as const

const PARENT_LAYOUT = ['display', 'flex-direction', 'grid-template-columns',
  'gap', 'align-items', 'justify-content'] as const

function pick(el: Element, props: readonly string[]): Record<string, string> {
  const cs = getComputedStyle(el)
  const out: Record<string, string> = {}
  for (const p of props) out[p] = cs.getPropertyValue(p)
  return out
}

export function captureElement(el: Element, id: string): PinnedElement {
  const r = el.getBoundingClientRect()
  const bboxViewport: BBox = { x: r.x, y: r.y, w: r.width, h: r.height }
  const bboxDocument: BBox = { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }
  return {
    id,
    selector: generateSelector(el),
    tag: el.tagName.toLowerCase(),
    element_id: el.id || null,
    classes: Array.from(el.classList),
    bbox_viewport: bboxViewport,
    bbox_document: bboxDocument,
    text_excerpt: ((el as HTMLElement).innerText ?? el.textContent ?? '').trim().slice(0, 120),
    computed_css: pick(el, CURATED),
    parent_layout: el.parentElement ? pick(el.parentElement, PARENT_LAYOUT) : {},
  }
}
```

**Step 4: Verify pass** — `npx vitest run tests/unit/inspect.test.ts` → PASS. (happy-dom's `getComputedStyle` returns empty strings for unset props — the test only asserts key presence plus the inline-styled `display:flex`.)

**Step 5: Commit** — `git commit -am "feat: element metadata capture with curated CSS and parent layout"`

---### Task 7: Session store

**Files:**
- Create: `src/shared/session.ts`
- Test: `tests/unit/session.test.ts`

Single active session in `chrome.storage.local` under key `"session"`. IDs (`E1`, `D1`, `N1`, `page-01`) are session-scoped counters derived from existing data (no globals — must survive rehydration).

**Step 1: Write the failing test**

```ts
// tests/unit/session.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { __resetChromeStore } from '../setup'
import {
  createSession, loadSession, saveSession, discardSession,
  ensurePageEntry, nextId,
} from '../../src/shared/session'

describe('session store', () => {
  beforeEach(() => __resetChromeStore())

  it('creates and loads a session', async () => {
    const s = await createSession()
    expect(s.status).toBe('active')
    expect((await loadSession())?.id).toBe(s.id)
  })

  it('loadSession returns null when none exists', async () => {
    expect(await loadSession()).toBeNull()
  })

  it('discard removes the session', async () => {
    await createSession()
    await discardSession()
    expect(await loadSession()).toBeNull()
  })

  it('ensurePageEntry creates one entry per url visit and numbers pages', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, pages: [] }
    const p1 = ensurePageEntry(s, 'https://a.com/', 'A')
    expect(p1.page_id).toBe('page-01')
    expect(ensurePageEntry(s, 'https://a.com/', 'A')).toBe(p1) // same current page → same entry
    const p2 = ensurePageEntry(s, 'https://a.com/pricing', 'P')
    expect(p2.page_id).toBe('page-02')
    // returning to a previously-seen URL after navigating away = NEW entry (PRD: state may differ)
    const p3 = ensurePageEntry(s, 'https://a.com/', 'A')
    expect(p3.page_id).toBe('page-03')
  })

  it('nextId numbers per kind across all pages', () => {
    const s = { id: 'x', created_at: '', status: 'active' as const, pages: [] }
    const p1 = ensurePageEntry(s, 'https://a.com/', 'A')
    p1.elements.push({ id: nextId(s, 'E') } as never)
    const p2 = ensurePageEntry(s, 'https://a.com/b', 'B')
    expect(nextId(s, 'E')).toBe('E2')
    expect(nextId(s, 'N')).toBe('N1')
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement**

```ts
// src/shared/session.ts
import type { Session, PageEntry } from './types'

const KEY = 'session'

export async function createSession(): Promise<Session> {
  const s: Session = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    status: 'active',
    pages: [],
  }
  await chrome.storage.local.set({ [KEY]: s })
  return s
}

export async function loadSession(): Promise<Session | null> {
  const { [KEY]: s } = await chrome.storage.local.get(KEY)
  return (s as Session | undefined) ?? null
}

export async function saveSession(s: Session): Promise<void> {
  await chrome.storage.local.set({ [KEY]: s })
}

export async function discardSession(): Promise<void> {
  await chrome.storage.local.remove(KEY)
}

/** Current page = last entry iff same URL; otherwise append a new numbered entry. */
export function ensurePageEntry(s: Session, url: string, title: string): PageEntry {
  const last = s.pages[s.pages.length - 1]
  if (last && last.url === url) return last
  const entry: PageEntry = {
    page_id: `page-${String(s.pages.length + 1).padStart(2, '0')}`,
    url, title,
    captured_at: null, viewport: null, screenshot: null,
    elements: [], drawings: [], notes: [],
  }
  s.pages.push(entry)
  return entry
}

export function nextId(s: Session, kind: 'E' | 'D' | 'N'): string {
  const field = { E: 'elements', D: 'drawings', N: 'notes' }[kind] as 'elements' | 'drawings' | 'notes'
  const count = s.pages.reduce((n, p) => n + p[field].length, 0)
  return `${kind}${count + 1}`
}
```

**Step 4: Verify pass** — `npx vitest run tests/unit/session.test.ts` → PASS.

**Step 5: Commit** — `git commit -am "feat: session store with lazy page entries and stable id counters"`

---

### Task 8: Export serializers (`annotations.json`, `notes.md`, `manifest.json`)

**Files:**
- Create: `src/shared/export.ts`
- Test: `tests/unit/export.test.ts`

**Step 1: Write the failing test**

```ts
// tests/unit/export.test.ts
import { describe, it, expect } from 'vitest'
import { buildAnnotationsJson, buildNotesMd, buildManifest } from '../../src/shared/export'
import type { Session } from '../../src/shared/types'

const session: Session = {
  id: 'abc', created_at: '2026-07-13T14:30:00Z', status: 'publishing',
  pages: [{
    page_id: 'page-01', url: 'https://app.example.com/pricing', title: 'Pricing',
    captured_at: '2026-07-13T14:31:00Z',
    viewport: { width: 1440, height: 900, dpr: 2 },
    screenshot: 'data:image/png;base64,xxxx',
    elements: [{ id: 'E1', selector: 'button.cta', tag: 'button', element_id: null,
      classes: ['cta'], bbox_viewport: { x: 1, y: 2, w: 3, h: 4 },
      bbox_document: { x: 1, y: 2, w: 3, h: 4 }, text_excerpt: 'Start free trial',
      computed_css: {}, parent_layout: {} }],
    drawings: [],
    notes: [
      { id: 'N1', attached_to: 'E1', text: 'Align with card top edge' },
      { id: 'N2', attached_to: null, anchor: { x: 400, y: 300 }, text: 'Feels cramped' },
    ],
  }],
}

describe('export', () => {
  it('annotations.json rewrites screenshot to bundle path and matches schema', () => {
    const out = JSON.parse(buildAnnotationsJson(session))
    expect(out.schema_version).toBe('1.0')
    expect(out.session_id).toBe('abc')
    expect(out.pages[0].screenshot).toBe('screenshots/page-01.png')
    expect(out.pages[0].elements[0].id).toBe('E1')
    expect(out.pages[0]).not.toHaveProperty('page_id_internal')
  })

  it('uncaptured pages export with null screenshot', () => {
    const s = structuredClone(session)
    s.pages[0]!.screenshot = null
    expect(JSON.parse(buildAnnotationsJson(s)).pages[0].screenshot).toBeNull()
  })

  it('notes.md groups by page and cross-references element ids', () => {
    const md = buildNotesMd(session)
    expect(md).toContain('## page-01 — Pricing')
    expect(md).toContain('https://app.example.com/pricing')
    expect(md).toContain('**N1** (on E1 `button.cta` — “Start free trial”): Align with card top edge')
    expect(md).toContain('**N2** (floating): Feels cramped')
  })

  it('manifest.json has session metadata', () => {
    const m = JSON.parse(buildManifest(session, '0.1.0'))
    expect(m).toMatchObject({ session_id: 'abc', page_count: 1, extension_version: '0.1.0' })
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement**

```ts
// src/shared/export.ts
import type { Session, PageEntry } from './types'

export function buildAnnotationsJson(s: Session): string {
  return JSON.stringify({
    schema_version: '1.0',
    session_id: s.id,
    created_at: s.created_at,
    pages: s.pages.map((p) => ({
      ...p,
      screenshot: p.screenshot ? `screenshots/${p.page_id}.png` : null,
    })),
  }, null, 2)
}

function noteLine(p: PageEntry, n: PageEntry['notes'][number]): string {
  if (n.attached_to) {
    const el = p.elements.find((e) => e.id === n.attached_to)
    const ref = el ? ` \`${el.selector}\` — “${el.text_excerpt}”` : ''
    return `- **${n.id}** (on ${n.attached_to}${ref}): ${n.text}`
  }
  return `- **${n.id}** (floating): ${n.text}`
}

export function buildNotesMd(s: Session): string {
  const parts = [`# Feedback notes — session ${s.id}`, '']
  for (const p of s.pages) {
    if (p.notes.length === 0) continue
    parts.push(`## ${p.page_id} — ${p.title}`, '', `<${p.url}>`, '')
    parts.push(...p.notes.map((n) => noteLine(p, n)), '')
  }
  return parts.join('\n')
}

export function buildManifest(s: Session, extVersion: string): string {
  return JSON.stringify({
    session_id: s.id,
    created_at: s.created_at,
    page_count: s.pages.length,
    extension_version: extVersion,
  }, null, 2)
}
```

**Step 4: Verify pass** — PASS.

**Step 5: Commit** — `git commit -am "feat: bundle serializers for annotations.json, notes.md, manifest.json"`

---

### Task 9: Zip assembly

**Files:**
- Create: `src/background/bundle.ts`
- Test: `tests/unit/bundle.test.ts`

**Step 1: Write the failing test**

```ts
// tests/unit/bundle.test.ts
import { describe, it, expect } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { buildZip } from '../../src/background/bundle'
import type { Session } from '../../src/shared/types'

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const session: Session = {
  id: 'abc', created_at: '2026-07-13T14:30:00Z', status: 'publishing',
  pages: [{
    page_id: 'page-01', url: 'https://a.com', title: 'A',
    captured_at: '2026-07-13T14:31:00Z', viewport: { width: 100, height: 100, dpr: 1 },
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
    expect(ann.pages[0].screenshot).toBe('screenshots/page-01.png')
    expect(files['screenshots/page-01.png']!.length).toBeGreaterThan(50) // decoded png bytes
  })

  it('omits screenshot file for uncaptured pages', () => {
    const s = structuredClone(session)
    s.pages[0]!.screenshot = null
    expect(Object.keys(unzipSync(buildZip(s, '0.1.0')))).not.toContain('screenshots/page-01.png')
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement**

```ts
// src/background/bundle.ts
import { zipSync, strToU8 } from 'fflate'
import type { Session } from '../shared/types'
import { buildAnnotationsJson, buildNotesMd, buildManifest } from '../shared/export'

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export function buildZip(session: Session, extVersion: string): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    'manifest.json': strToU8(buildManifest(session, extVersion)),
    'annotations.json': strToU8(buildAnnotationsJson(session)),
    'notes.md': strToU8(buildNotesMd(session)),
  }
  for (const p of session.pages) {
    if (p.screenshot) {
      files[`screenshots/${p.page_id}.png`] = [dataUrlToBytes(p.screenshot), { level: 0 }]
    }
  }
  return zipSync(files)
}
```

**Step 4: Verify pass** — PASS.

**Step 5: Commit** — `git commit -am "feat: fflate zip assembly for feedback bundle"`

---

### Task 10: Overlay host + toolbar + mode switching

**Files:**
- Create: `src/content/overlay.ts`, `src/content/toolbar.ts`, `src/content/styles.ts`
- Modify: `src/content/index.ts`
- Test: `tests/integration/overlay.test.ts` (structure only; visuals verified manually)

**Step 1: Write the failing test**

```ts
// tests/integration/overlay.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { mountOverlay, type Overlay } from '../../src/content/overlay'

describe('overlay', () => {
  let overlay: Overlay
  beforeEach(() => { document.body.innerHTML = ''; overlay = mountOverlay() })

  it('mounts a single host with data-annotate-root and a shadow root', () => {
    const host = document.querySelector('[data-annotate-root]')
    expect(host).toBeTruthy()
    expect(mountOverlay()).toBe(overlay) // idempotent — second call returns existing
    expect(document.querySelectorAll('[data-annotate-root]')).toHaveLength(1)
  })

  it('starts in select mode and switches modes', () => {
    expect(overlay.mode).toBe('select')
    overlay.setMode('draw')
    expect(overlay.mode).toBe('draw')
  })

  it('hideChrome hides toolbar but keeps annotation layer visible', () => {
    overlay.hideChrome()
    expect(overlay.toolbarEl.style.display).toBe('none')
    expect(overlay.annotationLayerEl.style.display).not.toBe('none')
    overlay.showChrome()
    expect(overlay.toolbarEl.style.display).not.toBe('none')
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement.** Key structure (complete the styling per design — fixed-position toolbar, high z-index, `all: initial` reset inside shadow root):

```ts
// src/content/overlay.ts
import { buildToolbar, type Mode } from './toolbar'
import { OVERLAY_CSS } from './styles'

export type { Mode }

export interface Overlay {
  mode: Mode
  setMode(m: Mode): void
  hideChrome(): void
  showChrome(): void
  toolbarEl: HTMLElement
  annotationLayerEl: HTMLElement   // canvas strokes + pins + notes live here
  chromeLayerEl: HTMLElement       // toolbar, tooltips — hidden during capture
  shadow: ShadowRoot
  destroy(): void
}

let current: Overlay | null = null

export function mountOverlay(): Overlay {
  if (current) return current
  const host = document.createElement('div')
  host.setAttribute('data-annotate-root', '')
  const shadow = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = OVERLAY_CSS
  shadow.appendChild(style)

  const annotationLayerEl = document.createElement('div')
  annotationLayerEl.className = 'annotation-layer'
  const chromeLayerEl = document.createElement('div')
  chromeLayerEl.className = 'chrome-layer'
  shadow.append(annotationLayerEl, chromeLayerEl)

  const overlay: Overlay = {
    mode: 'select',
    setMode(m) {
      overlay.mode = m
      toolbarEl.dataset['mode'] = m
      onModeChange.forEach((fn) => fn(m))
    },
    hideChrome() { chromeLayerEl.style.display = 'none' },
    showChrome() { chromeLayerEl.style.display = '' },
    get toolbarEl() { return toolbarEl },
    annotationLayerEl, chromeLayerEl, shadow,
    destroy() { host.remove(); current = null },
  }
  const onModeChange: Array<(m: Mode) => void> = []
  const toolbarEl = buildToolbar(overlay)
  chromeLayerEl.appendChild(toolbarEl)
  document.documentElement.appendChild(host)
  current = overlay
  return overlay
}
```

`src/content/toolbar.ts`: builds a fixed toolbar (top-center) with buttons: Draw ✏️ / Select ⌖ / Text 📝 mode toggles, color swatches (visible in draw mode), Undo, Capture 📸, Publish ⬆, Discard 🗑, and an annotation counter. Buttons call `overlay.setMode(...)` or dispatch `CustomEvent`s (`annotate:capture`, `annotate:publish`, `annotate:discard`, `annotate:undo`) on the host — `index.ts` wires these to actions in later tasks.

`src/content/styles.ts`: exports `OVERLAY_CSS` string — `:host { all: initial }`; `.chrome-layer` toolbar fixed at `top: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647`; `.annotation-layer` children positioned absolute in document space (container is `position: absolute; top: 0; left: 0` sized to `documentElement.scrollHeight`). Pointer-events: annotation layer `none` by default (so the page stays usable); mode-specific surfaces enable them.

**Step 4: Verify pass** — `npx vitest run tests/integration/overlay.test.ts` → PASS.

**Step 5: Manual verification** — `npm run build`, load `dist/` unpacked, open any site, click extension icon (temporary: make `index.ts` mount overlay on injection). Expected: toolbar visible, mode buttons toggle active state, page still scrolls/clicks normally.

**Step 6: Commit** — `git commit -am "feat: shadow DOM overlay host with toolbar and mode switching"`

---

### Task 11: Draw mode

**Files:**
- Create: `src/content/modes/draw.ts`
- Test: `tests/integration/draw.test.ts`

Canvas sized to viewport, fixed position, redrawn on scroll (strokes stored in document coords — design §2). Pen = freehand polyline; arrow = two-point line with arrowhead. Undo pops last stroke on current page; Clear empties page strokes.

**Step 1: Write the failing test** (test the model, not pixels):

```ts
// tests/integration/draw.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { DrawController } from '../../src/content/modes/draw'
import type { Drawing } from '../../src/shared/types'

describe('DrawController', () => {
  let drawings: Drawing[]
  let ctl: DrawController
  beforeEach(() => {
    drawings = []
    ctl = new DrawController({
      getDrawings: () => drawings,
      addDrawing: (d) => drawings.push(d),
      removeLast: () => drawings.pop(),
      nextId: () => `D${drawings.length + 1}`,
      canvas: document.createElement('canvas'),
    })
  })

  it('records a pen stroke in document coordinates', () => {
    Object.defineProperty(window, 'scrollY', { value: 500, configurable: true })
    ctl.pointerDown(10, 20); ctl.pointerMove(15, 25); ctl.pointerUp()
    expect(drawings).toHaveLength(1)
    expect(drawings[0]).toMatchObject({ id: 'D1', type: 'pen', points: [[10, 520], [15, 525]] })
  })

  it('records an arrow as two points', () => {
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    ctl.setTool('arrow')
    ctl.pointerDown(0, 0); ctl.pointerMove(50, 50); ctl.pointerMove(100, 80); ctl.pointerUp()
    expect(drawings[0]).toMatchObject({ type: 'arrow', points: [[0, 0], [100, 80]] })
  })

  it('undo removes the last stroke', () => {
    ctl.pointerDown(0, 0); ctl.pointerUp()
    ctl.pointerDown(5, 5); ctl.pointerUp()
    ctl.undo()
    expect(drawings).toHaveLength(1)
  })

  it('ignores zero-length strokes', () => {
    ctl.pointerDown(10, 10); ctl.pointerUp()
    // single point pen stroke is kept as a dot? No — v1: require ≥2 points
    expect(drawings).toHaveLength(0)
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement** `DrawController`: constructor takes the deps object above plus current color state (`setColor(c)`, default `#ff3333`). `pointerDown/Move/Up` accumulate viewport points, convert with `viewportToDoc` at record time, arrows keep only first+latest point. A separate `renderAll(ctx, scroll)` draws every stroke translated by current scroll — called on scroll (rAF-throttled) and after mutations; arrowhead = two short lines at 30° off the shaft end. Wire pointer events on the canvas element (which has `pointer-events: auto` only in draw mode); the canvas itself is `position: fixed; inset: 0` sized to viewport × dpr.

**Step 4: Verify pass** — PASS.

**Step 5: Manual verification** — build + reload; draw pen strokes and arrows, scroll (strokes stay glued to content), undo works, switching to select mode makes canvas click-through.

**Step 6: Commit** — `git commit -am "feat: draw mode with pen, arrows, undo, scroll-anchored strokes"`

---

### Task 12: Element select mode

**Files:**
- Create: `src/content/modes/select.ts`
- Test: `tests/integration/select.test.ts`

**Step 1: Write the failing test**

```ts
// tests/integration/select.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { SelectController } from '../../src/content/modes/select'
import type { PinnedElement } from '../../src/shared/types'

describe('SelectController', () => {
  let pinned: PinnedElement[]
  let ctl: SelectController
  beforeEach(() => {
    document.body.innerHTML = `<button id="cta">Go</button><div data-annotate-root></div>`
    pinned = []
    ctl = new SelectController({
      getPinned: () => pinned,
      addPinned: (e) => pinned.push(e),
      removePinned: (id) => { pinned = pinned.filter((p) => p.id !== id) },
      nextId: () => `E${pinned.length + 1}`,
      annotationLayer: document.createElement('div'),
    })
  })

  it('pins a hovered element with full metadata', () => {
    ctl.pinElement(document.querySelector('#cta')!)
    expect(pinned[0]).toMatchObject({ id: 'E1', selector: '#cta', tag: 'button' })
  })

  it('never pins extension overlay nodes', () => {
    ctl.pinElement(document.querySelector('[data-annotate-root]')!)
    expect(pinned).toHaveLength(0)
  })

  it('pinning the same element twice unpins it (toggle)', () => {
    const el = document.querySelector('#cta')!
    ctl.pinElement(el)
    ctl.pinElement(el)
    expect(pinned).toHaveLength(0)
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement** `SelectController`:
- `hover(el)`: draws a highlight box (absolute-positioned div in annotation layer at the element's document bbox) + tooltip in chrome layer showing `tag#id.class1.class2` — skip if `el.closest('[data-annotate-root]')`.
- `pinElement(el)`: guard overlay nodes (return silently); toggle-unpin if this element is already pinned (track `WeakMap<Element, string>`); otherwise `captureElement(el, nextId())` (Task 6), `addPinned`, and render persistent outline + numbered badge (`E1`) at the bbox corner. Badge click → unpin.
- Event wiring: in select mode a full-viewport transparent surface has `pointer-events: auto`; it uses `elementsFromPoint(x, y)` and takes the first element not inside the overlay host — hover on `pointermove` (rAF-throttled), pin on `click` (with `preventDefault` so the page doesn't navigate).

**Step 4: Verify pass** — PASS.

**Step 5: Manual verification** — build + reload on a React site (hashed classes): hover shows DevTools-style tooltip, click pins with badge, selector in exported JSON later must not contain hash classes, badge click unpins, page links don't navigate while in select mode.

**Step 6: Commit** — `git commit -am "feat: element select mode with hover inspect, pin badges, toggle unpin"`

---

### Task 13: Text mode

**Files:**
- Create: `src/content/modes/text.ts`
- Test: `tests/integration/text.test.ts`

**Step 1: Write the failing test**

```ts
// tests/integration/text.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { TextController } from '../../src/content/modes/text'
import type { Note } from '../../src/shared/types'

describe('TextController', () => {
  let notes: Note[]
  let ctl: TextController
  beforeEach(() => {
    notes = []
    ctl = new TextController({
      getNotes: () => notes,
      addNote: (n) => notes.push(n),
      nextId: () => `N${notes.length + 1}`,
      findPinnedAt: () => null,
      annotationLayer: document.createElement('div'),
    })
  })

  it('creates a floating note at document coordinates', () => {
    Object.defineProperty(window, 'scrollY', { value: 100, configurable: true })
    ctl.beginNote(50, 60)          // viewport coords from click
    ctl.commitNote('Feels cramped')
    expect(notes[0]).toMatchObject({
      id: 'N1', attached_to: null, anchor: { x: 50, y: 160 }, text: 'Feels cramped',
    })
  })

  it('creates an element note when clicking a pinned element', () => {
    ctl = new TextController({
      getNotes: () => notes, addNote: (n) => notes.push(n),
      nextId: () => 'N1', findPinnedAt: () => 'E3',
      annotationLayer: document.createElement('div'),
    })
    ctl.beginNote(10, 10)
    ctl.commitNote('Align this')
    expect(notes[0]).toMatchObject({ id: 'N1', attached_to: 'E3', text: 'Align this' })
    expect(notes[0]!.anchor).toBeUndefined()
  })

  it('empty text cancels instead of creating a note', () => {
    ctl.beginNote(0, 0)
    ctl.commitNote('   ')
    expect(notes).toHaveLength(0)
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement** `TextController`: `beginNote(vx, vy)` checks `findPinnedAt(vx, vy)` (index over pinned bboxes, provided by `index.ts`); shows a small `<textarea>` in the chrome layer at that point with Save/Cancel (Enter=save, Esc=cancel). `commitNote(text)` trims; empty → cancel. Saved notes render as sticky-note boxes (annotation layer, document coords) with their `N#` badge; element notes render adjacent to the element's badge.

**Step 4: Verify pass** — PASS.

**Step 5: Commit** — `git commit -am "feat: text mode with element-attached and floating notes"`

---

### Task 14: Content script assembly + persistence + SPA detection

**Files:**
- Modify: `src/content/index.ts`
- Create: `src/content/page-session.ts`
- Test: `tests/integration/page-session.test.ts`

This wires overlay + three mode controllers to the session store: on injection, load-or-create session, `ensurePageEntry(location.href)`, rehydrate existing annotations for this page, and persist on change (debounced 500 ms + `pagehide`/`visibilitychange` flush). Patch `history.pushState`/`replaceState` + `popstate` to detect SPA routing → on URL change, flush, then `ensurePageEntry` for the new URL and re-render.

**Step 1: Write the failing test**

```ts
// tests/integration/page-session.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { __resetChromeStore } from '../setup'
import { PageSession } from '../../src/content/page-session'
import { createSession, loadSession } from '../../src/shared/session'

describe('PageSession', () => {
  beforeEach(() => { __resetChromeStore(); vi.useFakeTimers() })

  it('creates a page entry for the current url and persists annotations debounced', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await vi.advanceTimersByTimeAsync(600)
    const s = await loadSession()
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('onUrlChange flushes and starts a new page entry', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.onUrlChange('https://a.com/y', 'Y')
    const s = await loadSession()
    expect(s!.pages.map((p) => p.page_id)).toEqual(['page-01', 'page-02'])
    expect(s!.pages[0]!.notes).toHaveLength(1)
  })

  it('rehydrates annotations when re-initialized on the same page', async () => {
    await createSession()
    const ps = await PageSession.init('https://a.com/x', 'X')
    ps.addNote({ id: 'N1', attached_to: null, anchor: { x: 1, y: 2 }, text: 'hi' })
    await ps.flush()
    const ps2 = await PageSession.init('https://a.com/x', 'X')  // simulates reload
    expect(ps2.page.notes).toHaveLength(1)
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement** `PageSession`: holds `session: Session` and `page: PageEntry` (live references — `ensurePageEntry` mutates the session object), exposes `addNote/addDrawing/addPinned/removePinned/undoDrawing/nextId/flush/onUrlChange`. `flush()` = `saveSession(this.session)`. Mutating methods mark dirty + schedule debounced flush. `init` loads session (throws if none — background only injects when a session exists), `ensurePageEntry`, returns instance.

Then `src/content/index.ts` (not unit-tested — assembly only): mount overlay, construct controllers with `PageSession`-backed deps, wire toolbar CustomEvents, wire History API patch + `popstate` + `pagehide` flush, and `chrome.runtime.onMessage` handlers for `HIDE_CHROME`/`SHOW_CHROME` (used by capture, Task 15). Guard against double injection (`if (window.__annotateInjected) return`).

**Step 4: Verify pass** — PASS. Also `npm run typecheck`.

**Step 5: Commit** — `git commit -am "feat: page session wiring with debounced persistence and SPA url tracking"`

---

### Task 15: Background — injection lifecycle + capture

**Files:**
- Modify: `src/background/index.ts`
- Create: `src/background/capture.ts`
- Test: `tests/unit/capture.test.ts` (logic only; captureVisibleTab is E2E-verified)

Behavior (design §1–3):
- **Icon click** (`chrome.action.onClicked` — remove `default_popup` for v1; popup returns as P2, keep the popup dir): if URL is restricted (`chrome://`, `https://chromewebstore.google.com`, `file://` without access) → `chrome.action.setBadgeText({text: '✕'})` and notification "Can't annotate this page"; else create session if none, then inject content script.
- **`tabs.onUpdated`** (status `complete`): if a session is active and the tab had the toolbar, re-inject.
- **`CAPTURE_PAGE` message**: send `HIDE_CHROME` to tab → `await captureVisibleTab({format: 'png'})` → send `SHOW_CHROME` → re-verify selectors via `chrome.scripting.executeScript` (runs `document.querySelector(sel)` per element, sets `stale`) → stamp `captured_at`, `viewport`, screenshot data-URL into the page entry → save.

**Step 1: Write the failing test** for the pure part — restricted URL detection and capture orchestration with injected fakes:

```ts
// tests/unit/capture.test.ts
import { describe, it, expect, vi } from 'vitest'
import { isRestrictedUrl, capturePage } from '../../src/background/capture'

describe('isRestrictedUrl', () => {
  it.each(['chrome://extensions', 'chrome-extension://abc/x.html',
           'https://chromewebstore.google.com/detail/x', 'about:blank', 'edge://settings'])(
    'rejects %s', (u) => expect(isRestrictedUrl(u)).toBe(true))
  it.each(['https://app.example.com/pricing', 'http://localhost:3000/'])(
    'allows %s', (u) => expect(isRestrictedUrl(u)).toBe(false))
})

describe('capturePage', () => {
  it('hides chrome, captures, shows chrome, stamps page entry', async () => {
    const calls: string[] = []
    const deps = {
      sendToTab: vi.fn(async (_tab: number, msg: { kind: string }) => void calls.push(msg.kind)),
      captureTab: vi.fn(async () => { calls.push('CAPTURE'); return 'data:image/png;base64,x' }),
      checkSelectors: vi.fn(async () => ({ E1: true, E2: false })),
      now: () => '2026-07-13T15:00:00Z',
    }
    const page = { page_id: 'page-01', screenshot: null, captured_at: null, viewport: null,
      elements: [{ id: 'E1' }, { id: 'E2' }], drawings: [], notes: [],
      url: 'https://a.com', title: 'A' }
    await capturePage(1, page as never, { width: 1440, height: 900, dpr: 2 }, deps)
    expect(calls).toEqual(['HIDE_CHROME', 'CAPTURE', 'SHOW_CHROME'])
    expect(page.screenshot).toBe('data:image/png;base64,x')
    expect(page.captured_at).toBe('2026-07-13T15:00:00Z')
    expect((page.elements[1] as { stale?: boolean }).stale).toBe(true)
    expect((page.elements[0] as { stale?: boolean }).stale).toBeUndefined()
  })

  it('always restores chrome even if capture throws', async () => {
    const deps = {
      sendToTab: vi.fn(async () => {}),
      captureTab: vi.fn(async () => { throw new Error('quota') }),
      checkSelectors: vi.fn(async () => ({})),
      now: () => '',
    }
    const page = { elements: [], drawings: [], notes: [] }
    await expect(capturePage(1, page as never, { width: 0, height: 0, dpr: 1 }, deps)).rejects.toThrow()
    expect(deps.sendToTab).toHaveBeenLastCalledWith(1, { kind: 'SHOW_CHROME' })
  })
})
```

**Step 2: Verify fail** — FAIL.

**Step 3: Implement** `capture.ts` with the deps-injected `capturePage` (try/finally around hide→capture→show), `isRestrictedUrl` (`/^(chrome|chrome-extension|edge|about|devtools):/` or webstore host), then `index.ts` wiring: real deps use `chrome.tabs.sendMessage`, `chrome.tabs.captureVisibleTab(windowId, {format:'png'})`, and `chrome.scripting.executeScript` with a function arg that maps `selectors → boolean`. Message router: `CAPTURE_PAGE` (load session → find page by id → capturePage → save), `PUBLISH`/`DISCARD` (Task 16), `SESSION_STATUS`. Debounce Capture per tab (ignore if a capture is in flight — the 2/sec quota guard).

Also add to content `index.ts`: the pre-capture out-of-viewport check — before sending `CAPTURE_PAGE`, count annotations whose document bbox/anchor fails `isInViewport(...)`; if >0 show inline confirm on the toolbar: "N annotations not visible — Capture anyway / Cancel".

**Step 4: Verify pass** — PASS.

**Step 5: Manual verification** — build + reload; on a real page: annotate, press Capture → toolbar blinks away and returns, popup/badge state shows page captured. Open `chrome.storage.local` in the service-worker devtools console to confirm the data-URL landed.

**Step 6: Commit** — `git commit -am "feat: background injection lifecycle and capture pipeline with stale re-check"`

---

### Task 16: Publish & discard

**Files:**
- Modify: `src/background/index.ts`
- Test: covered by Task 9 unit tests + E2E (Task 18); wiring is thin.

**Step 1: Implement** `PUBLISH` handler:

```ts
async function handlePublish(): Promise<void> {
  const session = await loadSession()
  if (!session || session.pages.length === 0) throw new Error('Nothing to publish')
  session.status = 'publishing'
  await saveSession(session)
  const uncaptured = session.pages.filter((p) => !p.screenshot).length
  // uncaptured pages still export (design §3) — surface count in the completion notification
  const zip = buildZip(session, chrome.runtime.getManifest().version)
  const stamp = session.created_at.replace(/[:.]/g, '-').slice(0, 19)
  const url = 'data:application/zip;base64,' + btoa(
    Array.from(zip, (b) => String.fromCharCode(b)).join(''))
  await chrome.downloads.download({ url, filename: `feedback-session-${stamp}.zip` })
  await discardSession()          // success only — failure leaves session intact (design §3)
}
```

Note: service workers lack `URL.createObjectURL`; the data-URL approach works for MV3 downloads. If bundles exceed ~50 MB revisit with an offscreen document — YAGNI for v1 (30-page soft cap).

Errors from `handlePublish` are caught by the message router and returned as `{ok: false, error}`; content toolbar shows the error and the session survives. `DISCARD` → confirm in toolbar UI → `discardSession()` + `destroy()` overlay.

Add the 30-page soft-cap warning: in content script when `session.pages.length >= 30`, toolbar shows a persistent "Large session (N pages)" hint.

**Step 2: Verify** — `npm run typecheck && npm test` → clean/PASS.

**Step 3: Manual verification** — full happy path: annotate 2 pages → capture both → Publish → zip lands in `~/Downloads`, unzip and inspect all four artifact types; open `annotations.json` and spot-check ids cross-reference `notes.md` and badge numbers on the PNGs.

**Step 4: Commit** — `git commit -am "feat: publish to local zip via downloads API; discard flow"`

---

### Task 17: E2E test (KR1 measurement)

**Files:**
- Create: `tests/e2e/happy-path.spec.ts`, `tests/e2e/fixtures/testpage.html`, `playwright.config.ts`

**Step 1: Write the E2E test.** Playwright launches Chromium with the built extension (`--load-extension=dist`). Fixture page: a static HTML with a pricing-card layout including hashed-class elements (`class="css-x9k2 cta"`) and a `data-testid` button, served via Playwright's built-in static server or `file://`… use `http-server`-style via playwright `webServer` on the fixture dir.

Test flow:
1. Open fixture page; trigger injection (`chrome.action.onClicked` can't be clicked in Playwright — expose a test hook: background also listens for `chrome.runtime.onMessageExternal` OR simpler: run `chrome.scripting` injection by evaluating in the service worker target: `sw.evaluate(() => startSession(tabId))` — Playwright can grab the service worker and call an exported `startSessionForTab(tabId)`).
2. In the page, programmatically pin the `.cta` button and add a note (dispatch the same CustomEvents the UI uses, or expose `window.__annotateTestApi` in dev builds only — gate on `import.meta.env.MODE === 'development'`... build a separate `npm run build:e2e` with a `VITE_E2E=1` define that enables the hook).
3. Capture, then Publish; intercept the download (`page.waitForEvent('download')` doesn't fire for `chrome.downloads` — instead read the zip bytes: have the test hook return the zip via the same `buildZip` path by sending a `PUBLISH_DRYRUN` message that responds with base64 instead of downloading).
4. Unzip in the test (fflate), assert: all four artifact types present; `annotations.json` parses; **for every element, `page.locator(el.selector)` resolves to exactly one node and its text matches `text_excerpt`** — this is KR1, automated.

```ts
// tests/e2e/happy-path.spec.ts — skeleton
import { test, expect, chromium } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'
import path from 'node:path'

test('annotate → capture → publish produces a valid, re-resolvable bundle', async () => {
  const dist = path.resolve('dist')
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  })
  const [sw] = ctx.serviceWorkers().length ? ctx.serviceWorkers() : [await ctx.waitForEvent('serviceworker')]
  const page = await ctx.newPage()
  await page.goto('http://localhost:8788/testpage.html')

  const tabId = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true })
    await (globalThis as never as { startSessionForTab: (id: number) => Promise<void> })
      .startSessionForTab(tab!.id!)
    return tab!.id!
  })

  await page.evaluate(() => window.__annotateTestApi!.pinBySelector('.cta'))
  await page.evaluate(() => window.__annotateTestApi!.addFloatingNote(100, 100, 'cramped'))
  await sw.evaluate((id) => (globalThis as never as { captureForTab: (id: number) => Promise<void> }).captureForTab(id), tabId)

  const zipB64 = await sw.evaluate(() =>
    (globalThis as never as { publishDryRun: () => Promise<string> }).publishDryRun())
  const files = unzipSync(Uint8Array.from(atob(zipB64), (c) => c.charCodeAt(0)))
  const ann = JSON.parse(strFromU8(files['annotations.json']!))

  expect(files['notes.md']).toBeTruthy()
  expect(files['screenshots/page-01.png']!.length).toBeGreaterThan(1000)
  for (const el of ann.pages[0].elements) {
    await expect(page.locator(el.selector)).toHaveCount(1)   // KR1
  }
  await ctx.close()
})
```

**Step 2: Add the E2E build hooks** — `VITE_E2E` define exposing `startSessionForTab`, `captureForTab`, `publishDryRun` on the service worker global and `window.__annotateTestApi` in content (all tree-shaken out of production builds). Add `"build:e2e": "VITE_E2E=1 vite build"` and `"test:e2e": "npm run build:e2e && playwright test"`.

**Step 3: Run** — `npm run test:e2e` → PASS. This will take iteration; the hooks are the fiddly part. Expected failure modes to debug in order: extension not loading (check `dist/manifest.json`), service worker not found (wait/retry), injection timing (poll for `[data-annotate-root]`).

**Step 4: Commit** — `git commit -am "test: e2e happy path validating bundle and KR1 selector re-resolution"`

---

### Task 18: Dogfood hardening checklist (manual, closes v1)

No new code planned — this is structured verification against the design's edge cases on real sites, fixing what breaks:

1. React app with CSS-in-JS (per PRD: Vector, LEVVL, GEO Platform frontends): pin 10 elements → publish → re-run each selector in DevTools console. Fix stability regexes as needed (tests in Task 4 are the spec to extend).
2. SPA route change mid-session → annotations grouped per URL correctly.
3. Reload mid-session → annotations rehydrate and render at correct positions.
4. `chrome://extensions` → graceful "can't annotate" badge.
5. Page with cross-origin iframe → iframe element pinnable, internals not, no crashes.
6. Zoomed page (Cmd+/-) → capture metadata carries correct dpr/viewport.
7. Discard → storage empty, overlay removed.

Log every deviation as a TODO in `docs/plans/2026-07-13-dogfood-findings.md`; fix P0s before calling v1 done.

**Commit** — `git commit -am "docs: dogfood findings and fixes"`

---

## Task order & dependencies

```
1 (scaffold) → 2 (types) → 3,4 (parallel: coords, stability)
4 → 5 (selector) → 6 (inspect)
2 → 7 (session) → 8 (export) → 9 (zip)
1 → 10 (overlay) → 11,12,13 (modes; 12 needs 6)
7+10..13 → 14 (assembly) → 15 (capture) → 16 (publish) → 17 (e2e) → 18 (dogfood)
```

Out of scope (PRD): keyboard shortcuts, settings, re-edit captured pages (P1/P2); anything under "Explicitly deferred".
