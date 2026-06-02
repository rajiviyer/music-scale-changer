import { defineManifest } from '@crxjs/vite-plugin';
import packageJson from './package.json';

const { version, name, description } = packageJson;

export default defineManifest((env) => ({
  manifest_version: 3,
  name: env.mode === 'development' ? `[DEV] ${name}` : name,
  version,
  version_name: version,
  description,
  minimum_chrome_version: '116',
  permissions: ['activeTab', 'storage', 'offscreen', 'tabCapture', 'downloads'],
  host_permissions: ['*://www.youtube.com/*'],
  optional_host_permissions: ['*://*/*'],
  background: {
    service_worker: 'src/background/service-worker.ts',
    type: 'module',
  },
  action: {
    default_popup: 'src/popup/index.html',
    default_title: 'Music Scale Changer',
  },
  content_scripts: [
    {
      js: ['src/content/youtube.ts'],
      matches: ['*://www.youtube.com/watch*', '*://www.youtube.com/shorts/*'],
      run_at: 'document_idle',
    },
  ],
  web_accessible_resources: [
    {
      resources: ['assets/*', 'src/offscreen/offscreen.html'],
      matches: ['*://www.youtube.com/*', '*://*/*'],
    },
  ],
}));
