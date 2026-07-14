import { defineManifest } from '@crxjs/vite-plugin'

export default defineManifest({
  manifest_version: 3,
  name: 'Annotate',
  version: '0.1.0',
  description: 'Turn visual UI feedback into structured, AI-readable bundles.',
  permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'downloads', 'tabs'],
  host_permissions: ['<all_urls>'],
  // v1.3: the popup is the single entry point. With default_popup set,
  // chrome.action.onClicked no longer fires — the popup drives start/resume,
  // export, and discard via messages (START_SESSION / PUBLISH / DISCARD).
  action: { default_popup: 'src/popup/index.html' },
  background: { service_worker: 'src/background/index.ts', type: 'module' },
  // Options page: staging/production domain lists for environment
  // classification (CAPTURE.md §Environments).
  options_ui: { page: 'src/options/index.html', open_in_tab: false },
  // v1.6 collector: MAIN world so it can wrap the page's own console/fetch/XHR,
  // document_start so the ring buffer exists before app code runs. As an
  // extension-registered script it is exempt from the page's CSP. The `.iife.ts`
  // name makes CRXJS emit a standalone bundle (no chrome-runtime loader, which
  // would not work in the MAIN world). Buffer contents never leave the page
  // unless the user captures it during a feedback session.
  content_scripts: [
    {
      js: ['src/content/collector.iife.ts'],
      matches: ['http://*/*', 'https://*/*'],
      run_at: 'document_start',
      world: 'MAIN',
    },
  ],
  icons: {},
  // The content script is injected on demand (chrome.scripting.executeScript);
  // CRXJS bundles it and emits its own web_accessible_resources entry via the
  // `../content/index?script` import in the background — no manual entry needed.
})
