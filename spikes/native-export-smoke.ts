/**
 * Smoke test: extension popup starts a native export via the helper and waits for completion.
 *
 * Prerequisites: pnpm build && helper running (pnpm helper)
 * Usage: pnpm spike:native-export
 */
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNativeHelperHealth, getNativeExportJob, startNativeExport } from '../src/shared/native-helper-client';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const EXTENSION_PATH = resolve(ROOT, 'dist');
const PROFILE_DIR = resolve(ROOT, '.playwright-profile');
const YOUTUBE_URL = process.env.YOUTUBE_URL ?? 'https://www.youtube.com/watch?v=tegg6E8D-HE';
const EXPORT_FORMAT = process.env.EXPORT_FORMAT === 'mp4' ? 'mp4' : 'mp3';

async function getExtensionId(context: BrowserContext): Promise<string> {
  const existing = context.serviceWorkers();
  if (existing.length > 0) {
    return new URL(existing[0]!.url()).host;
  }
  const worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  return new URL(worker.url()).host;
}

async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  const workers = context.serviceWorkers();
  if (workers.length > 0) {
    return workers[0]!;
  }
  return context.waitForEvent('serviceworker', { timeout: 15_000 });
}

async function dismissYouTubeConsent(page: Page): Promise<void> {
  const accept = page.locator(
    'button:has-text("Accept all"), button:has-text("Reject all"), button:has-text("I agree")',
  );
  if (await accept.first().isVisible({ timeout: 4000 }).catch(() => false)) {
    await accept.first().click().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const health = await checkNativeHelperHealth();
  if (!health.ok) {
    throw new Error('Native helper is not running. Start it with: pnpm helper');
  }

  mkdirSync(PROFILE_DIR, { recursive: true });

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  try {
    const page = await context.newPage();
    console.info('[native-smoke] Opening', YOUTUBE_URL);
    await page.goto(YOUTUBE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await dismissYouTubeConsent(page);

    const extensionId = await getExtensionId(context);
    const worker = await getServiceWorker(context);
    console.info('[native-smoke] Extension loaded:', extensionId);

    const popup = await context.newPage();
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/src/popup/index.html`, {
      waitUntil: 'domcontentloaded',
    });

    const helperLine = popup.locator('#helper-status');
    await helperLine.waitFor({ state: 'attached', timeout: 10_000 });
    await popup.waitForFunction(
      () => {
        const el = document.querySelector('#helper-status');
        return el?.getAttribute('data-state') === 'online';
      },
      undefined,
      { timeout: 15_000 },
    );
    const helperText = await helperLine.textContent();
    console.info('[native-smoke] Helper status:', helperText);
    if (!helperText?.includes('connected')) {
      throw new Error(`Popup does not see native helper: ${helperText ?? '(empty)'}`);
    }

    console.info('[native-smoke] Starting export via helper API (same path as popup)…');
    const job = await startNativeExport({
      url: YOUTUBE_URL,
      format: EXPORT_FORMAT,
      semitones: -2,
      fineTuneCents: 0,
      filename: `native-smoke-test.${EXPORT_FORMAT}`,
    });

    let lastProgress = -1;
    for (let i = 0; i < 180; i += 1) {
      const update = await getNativeExportJob(job.id);
      if (update.progress !== lastProgress || update.status !== 'downloading') {
        console.info('[native-smoke]', update.status, `${update.progress}%`, update.message);
        lastProgress = update.progress;
      }
      if (update.status === 'done') {
        const downloadId = await popup.evaluate(
          async ({ jobId, filename }) => {
            const response = await fetch(`http://127.0.0.1:38472/v1/jobs/${jobId}/download`);
            if (!response.ok) {
              throw new Error('Native export download failed.');
            }
            const buffer = await response.arrayBuffer();
            const type = filename.endsWith('.mp4') ? 'video/mp4' : 'audio/mpeg';
            const blob = new Blob([buffer], { type });
            const url = URL.createObjectURL(blob);
            try {
              return await chrome.downloads.download({ url, filename, saveAs: false });
            } finally {
              URL.revokeObjectURL(url);
            }
          },
          { jobId: job.id, filename: update.filename },
        );
        console.info('[native-smoke] Download id:', downloadId);
        if (!downloadId || downloadId < 0) {
          throw new Error(`Download failed with id ${downloadId}`);
        }
        console.info('[native-smoke] PASS — export completed and download triggered.');
        return;
      }
      if (update.status === 'error') {
        throw new Error(update.error ?? update.message ?? 'Export failed.');
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    throw new Error('Timed out waiting for native export to finish.');
  } finally {
    await context.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('[native-smoke] FAIL —', message);
  process.exitCode = 1;
});
