import { defineConfig } from 'vite';
import { crx } from '@crxjs/vite-plugin';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import manifest from './manifest.config';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    crx({
      manifest,
      browser: 'chrome',
      contentScripts: {
        hmrTimeout: mode === 'development' ? 10000 : 5000,
      },
    }),
    {
      name: 'copy-lame-min',
      buildStart() {
        mkdirSync(resolve(__dirname, 'public'), { recursive: true });
        copyFileSync(
          resolve(__dirname, 'node_modules/lamejs/lame.min.js'),
          resolve(__dirname, 'public/lame.min.js'),
        );
      },
    },
  ],
  build: {
    sourcemap: mode === 'development',
    modulePreload: false,
    rollupOptions: {
      input: {
        offscreen: resolve(__dirname, 'src/offscreen/offscreen.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('@ffmpeg/ffmpeg') || id.includes('@ffmpeg/util')) {
            return 'ffmpeg';
          }
          if (id.includes('tone')) {
            return 'tone';
          }
        },
      },
    },
  },
}));
