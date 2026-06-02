import { defineManifest } from '@crxjs/vite-plugin';
import packageJson from './package.json';

const { version, name, description } = packageJson;

const YOUTUBE_MATCHES = [
  '*://www.youtube.com/*',
  '*://youtube.com/*',
  '*://m.youtube.com/*',
  '*://music.youtube.com/*',
];

export default defineManifest((env) => ({
  manifest_version: 3,
  name: env.mode === 'development' ? '[DEV] Music Scale Changer' : 'Music Scale Changer',
  version,
  version_name: version,
  description,
  minimum_chrome_version: '116',
  permissions: ['activeTab', 'storage', 'offscreen', 'tabCapture', 'downloads', 'scripting'],
  host_permissions: YOUTUBE_MATCHES,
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
      matches: YOUTUBE_MATCHES,
      run_at: 'document_idle',
    },
  ],
  web_accessible_resources: [
    {
      resources: ['assets/*', 'src/offscreen/offscreen.html'],
      matches: ['*://*/*', ...YOUTUBE_MATCHES],
    },
  ],
}));
