import { defineConfig } from '@playwright/test'

// E2E for the built MV3 extension. The spec launches a persistent Chromium
// context with dist/ loaded, so a single worker / no parallelism.
export default defineConfig({
  testDir: './tests/e2e',
  // `.e2e.ts`, not `.spec.ts`, so Vitest's default include glob (**/*.spec.ts)
  // never collects this Playwright suite.
  testMatch: '**/*.e2e.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  webServer: {
    command: 'node tests/e2e/serve.mjs',
    port: 8788,
    reuseExistingServer: true,
    timeout: 30_000,
  },
})
