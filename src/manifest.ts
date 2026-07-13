import { defineManifest } from '@crxjs/vite-plugin'

export default defineManifest({
  manifest_version: 3,
  name: 'Annotate',
  version: '0.1.0',
  description: 'Turn visual UI feedback into structured, AI-readable bundles.',
  permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'downloads', 'tabs'],
  host_permissions: ['<all_urls>'],
  // No default_popup in v1: chrome.action.onClicked must fire so the background
  // can start a session and inject the content script. The popup dir stays on
  // disk, unused (returns in P2).
  action: {},
  background: { service_worker: 'src/background/index.ts', type: 'module' },
  icons: {},
  // The content script is injected on demand (chrome.scripting.executeScript);
  // CRXJS bundles it and emits its own web_accessible_resources entry via the
  // `../content/index?script` import in the background — no manual entry needed.
})
