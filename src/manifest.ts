import { defineManifest } from '@crxjs/vite-plugin'

export default defineManifest({
  manifest_version: 3,
  name: 'Annotate',
  version: '0.2.0',
  description: 'Turn visual UI feedback into structured, AI-readable bundles.',
  permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'downloads', 'tabs', 'alarms'],
  host_permissions: ['<all_urls>'],
  // v1.3: the popup is the single entry point. With default_popup set,
  // chrome.action.onClicked no longer fires — the popup drives start/resume,
  // export, and discard via messages (START_SESSION / PUBLISH / DISCARD).
  action: {
    default_popup: 'src/popup/index.html',
    default_icon: {
      16: 'src/assets/icons/icon-16.png',
      32: 'src/assets/icons/icon-32.png',
    },
  },
  // Orbiter connection settings (base URL, API key, default project).
  options_ui: { page: 'src/options/index.html', open_in_tab: true },
  background: { service_worker: 'src/background/index.ts', type: 'module' },
  // Brand mark (indigo signature gradient + white pin/orbit glyph). Generated
  // offline by scripts/gen-icons.mjs — re-run it after editing the source SVG.
  icons: {
    16: 'src/assets/icons/icon-16.png',
    32: 'src/assets/icons/icon-32.png',
    48: 'src/assets/icons/icon-48.png',
    128: 'src/assets/icons/icon-128.png',
  },
  // The content script is injected on demand (chrome.scripting.executeScript);
  // CRXJS bundles it and emits its own web_accessible_resources entry via the
  // `../content/index?script` import in the background — no manual entry needed.
})
