/**
 * Smoke test: load the unpacked extension, open a YouTube watch page,
 * activate pitch shift, reset, and re-apply to catch createMediaElementSource errors.
 *
 * Usage: pnpm build && pnpm spike:youtube-hook
 */
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const EXTENSION_PATH = resolve(ROOT, 'dist');
const PROFILE_DIR = resolve(ROOT, '.playwright-profile');
const YOUTUBE_URL = process.env.YOUTUBE_URL ?? 'https://www.youtube.com/watch?v=tegg6E8D-HE';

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

async function sendTabMessage(
  worker: Worker,
  tabId: number,
  message: Record<string, unknown>,
): Promise<unknown> {
  return worker.evaluate(
    async ({ targetTabId, payload }) => {
      return chrome.tabs.sendMessage(targetTabId, payload);
    },
    { targetTabId: tabId, payload: message },
  );
}

async function ensureContentScript(worker: Worker, tabId: number): Promise<boolean> {
  return Boolean(
    await worker.evaluate(
      async ({ targetTabId }) => {
        const ping = await chrome.tabs.sendMessage(targetTabId, { type: 'PING' }).catch(() => null);
        if (ping?.ok) {
          return true;
        }

        const manifest = chrome.runtime.getManifest();
        const files = manifest.content_scripts?.find((entry) =>
          entry.matches?.some((match) => match.includes('/watch')),
        )?.js;

        if (!files?.length) {
          return false;
        }

        await chrome.scripting.executeScript({
          target: { tabId: targetTabId },
          files: [...files],
        });

        const retry = await chrome.tabs.sendMessage(targetTabId, { type: 'PING' }).catch(() => null);
        return Boolean(retry?.ok);
      },
      { targetTabId: tabId },
    ),
  );
}

async function dismissYouTubeConsent(page: Page): Promise<void> {
  const accept = page.locator(
    'button:has-text("Accept all"), button:has-text("Reject all"), button:has-text("I agree")',
  );
  if (await accept.first().isVisible({ timeout: 4000 }).catch(() => false)) {
    await accept.first().click().catch(() => undefined);
  }
}

async function startPlayback(page: Page): Promise<void> {
  await page.waitForSelector('video', { timeout: 30_000 });
  await page.evaluate(() => {
    const video = document.querySelector('video') as HTMLVideoElement | null;
    if (!video) {
      throw new Error('No video element found.');
    }
    video.muted = true;
    void video.play();
  });
  await page.waitForFunction(() => {
    const video = document.querySelector('video') as HTMLVideoElement | null;
    return Boolean(video && !video.paused && video.currentTime > 0);
  }, undefined, { timeout: 20_000 });
}

async function main(): Promise<void> {
  mkdirSync(PROFILE_DIR, { recursive: true });

  const consoleErrors: string[] = [];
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
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('createMediaElementSource')) {
        consoleErrors.push(msg.text());
      }
    });

    console.info('[smoke] Opening', YOUTUBE_URL);
    await page.goto(YOUTUBE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await dismissYouTubeConsent(page);
    await startPlayback(page);

    const extensionId = await getExtensionId(context);
    const worker = await getServiceWorker(context);
    console.info('[smoke] Extension loaded:', extensionId);

    const tabId = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        throw new Error('No active tab.');
      }
      return tab.id;
    });

    const connected = await ensureContentScript(worker, tabId);
    if (!connected) {
      throw new Error('Could not inject YouTube content script.');
    }

    await sendTabMessage(worker, tabId, { type: 'ACTIVATE' });
    await sendTabMessage(worker, tabId, { type: 'ENABLE_KEY_DETECTION' });

    const applyPitch = async (semitones: number) => {
      const result = (await sendTabMessage(worker, tabId, {
        type: 'SET_PITCH',
        payload: { semitones, fineTuneCents: 0 },
      })) as { type?: string; payload?: { ok?: boolean; message?: string } } | undefined;

      const state = (await sendTabMessage(worker, tabId, { type: 'GET_STATE' })) as {
        type?: string;
        payload?: { connection?: string; statusMessage?: string; pitchActive?: boolean };
      };

      return { result, state: state?.payload };
    };

    console.info('[smoke] Applying -2 semitones…');
    const first = await applyPitch(-2);
    console.info('[smoke] connection:', first.state?.connection, first.state?.statusMessage ?? '');

    console.info('[smoke] Resetting pitch…');
    await sendTabMessage(worker, tabId, { type: 'RESET_PITCH' });
    await page.waitForTimeout(1000);

    console.info('[smoke] Re-applying -2 semitones…');
    const second = await applyPitch(-2);
    console.info('[smoke] connection:', second.state?.connection, second.state?.statusMessage ?? '');

    if (second.state?.connection === 'pitch_unavailable') {
      throw new Error(
        `Pitch hook failed after reset: ${second.state.statusMessage ?? 'pitch_unavailable'}`,
      );
    }

    if (consoleErrors.length > 0) {
      throw new Error(`Console reported MediaElementSource errors:\n${consoleErrors.join('\n')}`);
    }

    console.info('[smoke] PASS — pitch hook survived reset/re-apply cycle.');
  } finally {
    await context.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('[smoke] FAIL —', message);
  process.exitCode = 1;
});
