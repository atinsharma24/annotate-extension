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
  web_accessible_resources: [
    { resources: ['src/content/index.ts'], matches: ['<all_urls>'] },
  ],
})
