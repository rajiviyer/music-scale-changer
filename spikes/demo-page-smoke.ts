/**
 * End-to-end smoke test on your own page (the demo page), in Chromium with the built extension:
 *   key detection → target key → in-browser MP4 + MP3 → fast mode MP4 → "always enable on this site"
 *   → blocked-audio detection for a cross-origin video. Also screenshots the popup.
 *
 * Prerequisites: pnpm build; pnpm demo (serves http://localhost:5180); for fast mode the companion
 * (or `pnpm helper`) reachable on 127.0.0.1:38472.
 * Usage: tsx spikes/demo-page-smoke.ts [outDir]
 *
 * Playwright can't click the toolbar icon (which grants the extension the current page), so the test
 * loads a copy of dist/ whose manifest also grants localhost access.
 */
import { chromium, type BrowserContext, type Page } from 'playwright';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(process.argv[2] ?? resolve(ROOT, '.spike-output/demo'));
const DEMO_URL = process.env.DEMO_URL ?? 'http://localhost:5180/#morning-light';
const MEDIA = (slug: string): string => new URL(`media/${slug}.mp4`, DEMO_URL).href;
const SKIP_FAST = process.env.SKIP_FAST === '1';

function prepareExtension(): string {
  const dir = resolve(OUT_DIR, `ext-${Date.now()}`);
  cpSync(resolve(ROOT, 'dist'), dir, { recursive: true });
  const manifestPath = resolve(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = [...manifest.host_permissions, 'http://localhost/*', 'http://127.0.0.1/*'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return dir;
}

const log = (...args: unknown[]): void => console.info('[demo-smoke]', ...args);
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failures += 1;
  log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail));
}

async function tabMessage(popup: Page, message: unknown): Promise<any> {
  return popup.evaluate(async (msg) => {
    const [tab] = await chrome.tabs.query({ url: ['http://localhost/*', 'http://127.0.0.1/*'] });
    return chrome.tabs.sendMessage(tab!.id!, msg);
  }, message);
}

async function state(popup: Page): Promise<any> {
  return (await tabMessage(popup, { type: 'GET_STATE' }))?.payload;
}

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs: number): Promise<T> {
  const end = Date.now() + timeoutMs;
  let value = await fn();
  while (!ok(value) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 1000));
    value = await fn();
  }
  return value;
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const extDir = prepareExtension();
  const context: BrowserContext = await chromium.launchPersistentContext(resolve(OUT_DIR, `profile-${Date.now()}`), {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, '--autoplay-policy=no-user-gesture-required'],
  });

  try {
    const page = await context.newPage();
    page.on('console', (m) => m.text().includes('music-scale-changer') && log('[page]', m.text().slice(0, 160)));
    await page.goto(DEMO_URL);
    await page.waitForFunction(() => Boolean(document.querySelector('video')?.currentSrc));
    await page.evaluate(() => document.querySelector('video')!.play());
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const extId = new URL(worker.url()).host;
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/src/popup/index.html`);

    // Content script on a non-YouTube page.
    const ensured = await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://localhost/*' });
      return chrome.runtime.sendMessage({ type: 'ENSURE_CONTENT_SCRIPT', payload: { tabId: tab!.id! } });
    });
    check('content script injected on own page', Boolean(ensured?.ok));
    await tabMessage(popup, { type: 'ACTIVATE' });
    await tabMessage(popup, { type: 'ENABLE_KEY_DETECTION' });

    const meta = (await state(popup)).video;
    check('video found with page metadata', meta?.site === 'web' && meta.title === 'Morning Light', meta);
    check('direct file address for fast mode', meta?.sourceUrl === MEDIA('morning-light'), meta?.sourceUrl);
    check('audio not blocked (same site)', !meta?.audioBlockedReason, meta?.audioBlockedReason);

    // Key detection → target key.
    const detected = await waitFor(() => state(popup), (s) => Boolean(s?.keyDetection?.detectedKey), 40_000);
    const key = detected.keyDetection;
    check('key detected (C major or its relative A minor)', key.detectedKey === 'C major' || key.detectedKey === 'A minor', key);
    const target = key.detectedKey === 'A minor' ? 'B minor' : 'D major';
    await tabMessage(popup, { type: 'SET_TARGET_KEY', payload: { targetKey: target } });
    const applyResult = await tabMessage(popup, { type: 'APPLY_TARGET_KEY' });
    const applied = await state(popup);
    check(`apply target key ${target} → +2 semitones`, applied.semitones === 2, { semitones: applied.semitones, connection: applied.connection, applyResult });

    // Popup UI screenshot (popup normally reads the active tab; point it at the demo tab).
    const shot = await context.newPage();
    await shot.addInitScript(() => {
      const original = chrome.tabs.query.bind(chrome.tabs);
      (chrome.tabs as any).query = (info: chrome.tabs.QueryInfo) =>
        info.active ? original({ url: 'http://localhost/*' }) : original(info);
    });
    await shot.setViewportSize({ width: 380, height: 900 });
    await shot.goto(`chrome-extension://${extId}/src/popup/index.html`);
    await shot.waitForTimeout(2500);
    await shot.screenshot({ path: resolve(OUT_DIR, 'popup.png'), fullPage: true });
    log('popup screenshot:', resolve(OUT_DIR, 'popup.png'));
    await shot.close();

    // In-browser MP4 (records in real time, about 41 s).
    const download = page.waitForEvent('download', { timeout: 120_000 });
    const start = await tabMessage(popup, { type: 'START_AUDIO_EXPORT', payload: { tabId: 0, format: 'mp4' } });
    check('in-browser MP4 started', start?.payload?.ok === true, start?.payload);
    const file = await download;
    const mp4Path = resolve(OUT_DIR, 'browser-recording.mp4');
    await file.saveAs(mp4Path);
    check('in-browser MP4 saved', true, { name: file.suggestedFilename(), path: mp4Path });

    // In-browser MP3 (saved by the service worker).
    await waitFor(() => state(popup), (s) => s?.export?.status === 'idle', 15_000);
    await tabMessage(popup, { type: 'START_AUDIO_EXPORT', payload: { tabId: 0, format: 'mp3' } });
    const mp3 = await waitFor(() => state(popup), (s) => ['done', 'error'].includes(s?.export?.status), 120_000);
    check('in-browser MP3', mp3.export.status === 'done', mp3.export);

    // Fast mode with the video file's own address.
    if (!SKIP_FAST) {
      const fast = await popup.evaluate(async (url) => {
        await chrome.storage.session.remove('nativeExportState');
        await chrome.runtime.sendMessage({
          type: 'START_NATIVE_EXPORT',
          payload: { url, format: 'mp4', semitones: 2, fineTuneCents: 0, filename: 'Morning_Light_+2st.mp4' },
        });
        for (let i = 0; i < 180; i += 1) {
          const { nativeExportState: s } = await chrome.storage.session.get('nativeExportState');
          if (s && (s.status === 'done' || s.status === 'error')) {
            const [item] = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 });
            return { state: s, bytes: item?.fileSize, dl: item?.state };
          }
          await new Promise((r) => setTimeout(r, 1000));
        }
        return { state: 'timeout' };
      }, meta.sourceUrl);
      check('fast mode MP4 from own page', fast.state?.status === 'done' && fast.dl === 'complete', fast);
    }

    // Another song from the page's library: new video, key detection starts over.
    await page.click('.card[data-slug="night-drive"]');
    const switched = await waitFor(() => state(popup), (s) => s?.video?.title === 'Night Drive', 10_000);
    check('switching songs updates the video', switched?.video?.sourceUrl === MEDIA('night-drive'), switched?.video);
    await tabMessage(popup, { type: 'ENABLE_KEY_DETECTION' });
    const second = await waitFor(() => state(popup), (s) => s?.keyDetection?.detectedKey === 'E minor', 40_000);
    check('second song detected as E minor', second?.keyDetection?.detectedKey === 'E minor', second?.keyDetection);
    check('second song starts at its own pitch (0)', second?.semitones === 0, { semitones: second?.semitones });
    await page.click('.card[data-slug="morning-light"]');
    await waitFor(() => state(popup), (s) => s?.video?.title === 'Morning Light', 10_000);

    // "Always enable on this site": registered script runs after reload, and the key is remembered.
    const site = await popup.evaluate((url) => chrome.runtime.sendMessage({ type: 'SET_SITE_ENABLED', payload: { url, enabled: true } }), DEMO_URL);
    check('site registered', site?.enabled === true && site.pattern === 'http://localhost/*', site);
    await page.reload();
    await page.evaluate(() => document.querySelector('video')!.play());
    const afterReload = await waitFor(() => tabMessage(popup, { type: 'PING' }).catch(() => null), (r) => Boolean(r?.ok), 10_000);
    check('content script runs automatically after reload', Boolean(afterReload?.ok));
    const remembered = await waitFor(() => state(popup), (s) => s?.semitones === 2, 10_000);
    check('key remembered for this video', remembered?.semitones === 2, { semitones: remembered?.semitones, connection: remembered?.connection });
    const off = await popup.evaluate((url) => chrome.runtime.sendMessage({ type: 'SET_SITE_ENABLED', payload: { url, enabled: false } }), DEMO_URL);
    check('site unregistered', off?.enabled === false, off);

    // Cross-origin video: page on 127.0.0.1 playing a file from localhost.
    await page.goto(DEMO_URL.replace('localhost', '127.0.0.1'));
    await page.waitForFunction(() => Boolean(document.querySelector('video')?.currentSrc));
    await page.evaluate((src) => {
      const video = document.querySelector('video')!;
      video.src = src;
      return video.play();
    }, MEDIA('morning-light'));
    await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
      await chrome.runtime.sendMessage({ type: 'ENSURE_CONTENT_SCRIPT', payload: { tabId: tab!.id! } });
      await chrome.tabs.sendMessage(tab!.id!, { type: 'ACTIVATE' });
      await chrome.tabs.sendMessage(tab!.id!, { type: 'SET_PITCH', payload: { semitones: 3, fineTuneCents: 0 } });
    });
    const cross = await state(popup);
    check('cross-origin video: clear message instead of silence', cross.connection === 'pitch_unavailable' && Boolean(cross.video?.audioBlockedReason), {
      connection: cross.connection,
      reason: cross.video?.audioBlockedReason,
    });
    const stillAudible = await page.evaluate(() => !document.querySelector('video')!.paused);
    check('cross-origin video keeps playing untouched', stillAudible);
  } finally {
    await context.close();
  }
  log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error('[demo-smoke] ERROR —', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
