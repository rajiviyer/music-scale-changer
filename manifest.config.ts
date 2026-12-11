import { defineManifest } from '@crxjs/vite-plugin';
import packageJson from './package.json';
import identity from './extension-identity.json';
import { YOUTUBE_HOST_MATCHES, YOUTUBE_WATCH_MATCHES } from './src/shared/content-script';

const { version, name, description } = packageJson;

export default defineManifest((env) => ({
  manifest_version: 3,
  /** Pins the extension ID so the companion app's allowed_origins matches on every machine. */
  key: identity.key,
  name: env.mode === 'development' ? '[DEV] Music Scale Changer' : 'Music Scale Changer',
  version,
  version_name: version,
  description,
  minimum_chrome_version: '116',
  icons: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' },
  permissions: ['activeTab', 'storage', 'offscreen', 'tabCapture', 'downloads', 'scripting', 'nativeMessaging'],
  host_permissions: [...YOUTUBE_HOST_MATCHES, 'http://127.0.0.1:38472/*'],
  optional_host_permissions: ['*://*/*'],
  background: {
    service_worker: 'src/background/service-worker.ts',
    type: 'module',
  },
  action: {
    default_popup: 'src/popup/index.html',
    default_title: 'Music Scale Changer',
    default_icon: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' },
  },
  content_scripts: [
    {
      js: ['src/content/youtube.ts'],
      matches: YOUTUBE_WATCH_MATCHES,
      run_at: 'document_idle',
    },
  ],
  web_accessible_resources: [
    {
      resources: ['assets/*', 'src/offscreen/offscreen.html', 'lame.min.js'],
      matches: ['*://*/*', ...YOUTUBE_HOST_MATCHES],
    },
  ],
}));
