import { defineConfig } from 'vite'
import { crx } from '@crxjs/vite-plugin'
import manifest from './src/manifest'

export default defineConfig({
  plugins: [crx({ manifest })],
  // E2E-only test hooks are gated behind this compile-time constant. Production
  // builds (VITE_E2E unset) inline `false`, so the guarded blocks — and the
  // `window.__annotateTestApi` bridge / service-worker globals inside them — are
  // dead-code-eliminated by esbuild/Rollup. `npm run build:e2e` sets VITE_E2E=1.
  define: {
    __E2E__: JSON.stringify(process.env.VITE_E2E === '1'),
    // Set by Orbiter's extension packaging step so the downloaded build already
    // knows which Orbiter to talk to. Unset in local/dev builds, which keeps the
    // options page behaving exactly as before.
    __DEFAULT_ORBITER_URL__: JSON.stringify(process.env.ANNOTATE_DEFAULT_ORBITER_URL ?? ''),
  },
})
