/// <reference types="vite/client" />
/// <reference types="@crxjs/vite-plugin/client" />

// Compile-time flag injected by Vite's `define` (see vite.config.ts). True only
// under `npm run build:e2e` (VITE_E2E=1); `false` in production builds, so any
// `if (__E2E__) { ... }` block is stripped by dead-code elimination.
declare const __E2E__: boolean

// The Orbiter base URL this build is distributed for, injected by Vite's
// `define` from ANNOTATE_DEFAULT_ORBITER_URL. Orbiter stamps it in when it
// packages the extension for download, so a fresh install only needs an API
// key. Empty string when built outside that pipeline — the options page then
// falls back to the original blank field.
declare const __DEFAULT_ORBITER_URL__: string
