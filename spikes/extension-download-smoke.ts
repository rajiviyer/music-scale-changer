/**
 * Smoke test for both download paths inside a real Chromium with the built extension:
 *   1. In-browser MP4 recording (no companion needed) — real time, use a short video.
 *   2. Fast mode via the service worker (needs the companion/helper reachable on 127.0.0.1:38472).
 *
 * Usage: pnpm build && tsx spikes/extension-download-smoke.ts [outDir]
 * Env:   YOUTUBE_URL (default: a 19 s video), SKIP_FAST=1 / SKIP_BROWSER=1 to skip a part.
 *
 * Note: YouTube often refuses video data (HTTP 403) to automated browsers once Web Audio is
 * attached, which stalls playback; the in-browser part is then unreliable here but fine in a
 * normal Chrome profile.
 */
import { chromium, type BrowserContext } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION_PATH = resolve(ROOT, 'dist');
const OUT_DIR = resolve(process.argv[2] ?? resolve(ROOT, '.spike-output'));
const PROFILE_DIR = resolve(OUT_DIR, `profile-${Date.now()}`);
const BROWSER_FORMAT = process.env.BROWSER_FORMAT === 'mp3' ? 'mp3' : 'mp4';
const YOUTUBE_URL = process.env.YOUTUBE_URL ?? 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

async function extensionId(context: BrowserContext): Promise<string> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
  return new URL(worker.url()).host;
}

async function main(): Promise<void> {
  mkdirSync(PROFILE_DIR, { recursive: true });
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  try {
    const page = await context.newPage();
    const skipBrowser = process.env.SKIP_BROWSER === '1';
    page.on('console', (msg) => {
      if (msg.text().includes('music-scale-changer')) {
        console.info('[page]', msg.text().slice(0, 200));
      }
    });
    await page.goto(skipBrowser ? 'about:blank' : YOUTUBE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const consent = page.locator('button:has-text("Accept all"), button:has-text("Reject all")');
    if (await consent.first().isVisible({ timeout: 4000 }).catch(() => false)) {
      await consent.first().click();
    }
    if (!skipBrowser) await page.waitForFunction(() => {
      const v = document.querySelector<HTMLVideoElement>('video.html5-main-video');
      return Boolean(v && v.readyState >= 2 && Number.isFinite(v.duration));
    }, undefined, { timeout: 60_000 });
    await page.evaluate(() => document.querySelector<HTMLVideoElement>('video.html5-main-video')?.play());

    console.info('[smoke] video playing');
    const id = await extensionId(context);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/src/popup/index.html`);
    console.info('[smoke] extension', id);

    // 1. In-browser MP4 recording.
    if (!skipBrowser) {
    const downloadPromise = page.waitForEvent('download', { timeout: 3 * 60_000 });
    let finalState: { status?: string; message?: string } | undefined;
    const progress = setInterval(() => {
      void popup
        .evaluate(async () => {
          const [tab] = await chrome.tabs.query({ url: '*://www.youtube.com/*' });
          return chrome.tabs.sendMessage(tab!.id!, { type: 'GET_STATE' });
        })
        .then((state) => {
          finalState = state?.payload?.export;
          console.info('[smoke] page export:', JSON.stringify(finalState));
        })
        .catch(() => undefined);
      void page
        .evaluate(() => {
          const v = document.querySelector<HTMLVideoElement>('video.html5-main-video');
          const w = window as unknown as { __mscV?: HTMLVideoElement };
          w.__mscV ??= v ?? undefined;
          const player = document.querySelector('#movie_player');
          return {
            t: v?.currentTime.toFixed(1),
            paused: v?.paused,
            ready: v?.readyState,
            ended: v?.ended,
            videos: document.querySelectorAll('video').length,
            ad: player?.classList.contains('ad-showing'),
            err: v?.error?.message,
            same: w.__mscV === v,
            firstConnected: w.__mscV?.isConnected,
            src: v?.src.slice(-12),
          };
        })
        .then((v) => console.info('[smoke] video:', JSON.stringify(v)))
        .catch(() => undefined);
    }, 3000);
    const start = await popup.evaluate(async (format) => {
      const [tab] = await chrome.tabs.query({ url: '*://www.youtube.com/*' });
      const tabId = tab!.id!;
      await chrome.runtime.sendMessage({ type: 'ENSURE_CONTENT_SCRIPT', payload: { tabId } });
      await chrome.tabs.sendMessage(tabId, { type: 'ACTIVATE' });
      await chrome.tabs.sendMessage(tabId, { type: 'SET_PITCH', payload: { semitones: 4, fineTuneCents: 0 } });
      return chrome.tabs.sendMessage(tabId, { type: 'START_AUDIO_EXPORT', payload: { tabId, format } });
    }, BROWSER_FORMAT);
    console.info('[smoke] in-browser start:', JSON.stringify(start));
    if (BROWSER_FORMAT === 'mp3') {
      // MP3 is saved by the service worker; wait for the page to report the result.
      for (let i = 0; i < 120 && finalState?.status !== 'done' && finalState?.status !== 'error'; i += 1) {
        await new Promise((r) => setTimeout(r, 1000));
      }
      clearInterval(progress);
      console.info('[smoke] mp3 result:', JSON.stringify(finalState));
      return;
    }
    const download = await Promise.race([
      downloadPromise,
      new Promise<never>((_, reject) => {
        const check = setInterval(() => {
          if (finalState?.status === 'error') {
            clearInterval(check);
            reject(new Error(`export failed: ${finalState.message}`));
          }
        }, 500);
      }),
    ]).finally(() => clearInterval(progress));
    const browserFile = resolve(OUT_DIR, `browser-${download.suggestedFilename()}`);
    await download.saveAs(browserFile);
    console.info('[smoke] in-browser saved:', browserFile);
    }

    if (process.env.SKIP_FAST === '1') {
      return;
    }

    // 2. Fast mode through the service worker.
    const status = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_COMPANION_STATUS' }));
    console.info('[smoke] companion status:', JSON.stringify(status));
    const result = await popup.evaluate(async (url) => {
      await chrome.storage.session.remove('nativeExportState');
      await chrome.runtime.sendMessage({
        type: 'START_NATIVE_EXPORT',
        payload: { url, format: 'mp4', semitones: -3, fineTuneCents: 0, filename: 'fast-smoke.mp4' },
      });
      for (let i = 0; i < 600; i += 1) {
        const { nativeExportState: s } = await chrome.storage.session.get('nativeExportState');
        if (s && (s.status === 'done' || s.status === 'error')) {
          const [item] = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 });
          return { state: s, file: item?.filename, bytes: item?.fileSize, dlState: item?.state };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      return { state: 'timeout' };
    }, YOUTUBE_URL);
    console.info('[smoke] fast mode result:', JSON.stringify(result));
  } finally {
    await context.close();
  }
}

main().catch((error: unknown) => {
  console.error('[smoke] FAIL —', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
