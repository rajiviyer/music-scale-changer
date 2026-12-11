/**
 * Film the showcase scenes: drives the real extension on the demo page in Chromium, timing each
 * action to the voice-over, and captures frames of the page and the popup (CDP screencast).
 *
 * Writes showcase/build/rec/{page,popup}/NNNNNN.jpg + frames.json, and events.json with scene
 * markers and a timeline of what played (song, media time, pitch) for rebuilding the audio.
 *
 * Prerequisites: pnpm build; pnpm demo (http://localhost:5180); the companion on 127.0.0.1:38472;
 * voice timings in showcase/build/voice/timings.json.
 * Usage (from the project root): npx tsx showcase/video/record.ts
 */
import { chromium, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD = resolve(ROOT, 'showcase/build');
const OUT = resolve(BUILD, 'rec');
const SITE = 'http://localhost:5180/';
export const PAGE_SIZE = { width: 1760, height: 890 };
export const POPUP_SIZE = { width: 380, height: 600 };

type Timing = { seconds: number; lines: Array<[number, number, string]> };
const timings: Record<string, Timing> = JSON.parse(readFileSync(resolve(BUILD, 'voice/timings.json'), 'utf8'));

/** Extra seconds after the narration, to let the picture land. */
const HOLD: Record<string, number> = { memory: 2.5, detect: 1.0, download: 1.0 };
const now = (): number => Date.now() / 1000;
const sleep = (s: number): Promise<void> => new Promise((r) => setTimeout(r, s * 1000));
const log = (...a: unknown[]): void => console.info('[record]', ...a);

// ------------------------------------------------------------------ capture

interface Frame { file: string; t: number }

async function screencast(page: Page, name: string): Promise<{ cdp: CDPSession; frames: Frame[] }> {
  const dir = resolve(OUT, name);
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: Frame[] = [];
  cdp.on('Page.screencastFrame', (event) => {
    const file = `${String(frames.length).padStart(6, '0')}.jpg`;
    writeFileSync(resolve(dir, file), Buffer.from(event.data, 'base64'));
    frames.push({ file, t: event.metadata.timestamp ?? now() });
    void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
  return { cdp, frames };
}

/** A visible mouse pointer (screen recordings don't include the real one). */
const CURSOR_SCRIPT = `
(() => {
  const make = () => {
    if (document.getElementById('__cursor')) return;
    const c = document.createElement('div');
    c.id = '__cursor';
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2.5l15 9.2-6.6 1.4 3.9 7.2-2.6 1.4-3.9-7.2L5 19z" fill="white" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>';
    c.style.cssText = 'position:fixed;left:-60px;top:-60px;z-index:2147483647;pointer-events:none;transition:none;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))';
    const ring = document.createElement('div');
    ring.id = '__ring';
    ring.style.cssText = 'position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:3px solid rgba(255,255,255,.9);z-index:2147483646;pointer-events:none;opacity:0;transform:scale(.4);transition:transform .35s ease-out,opacity .45s ease-out';
    document.documentElement.append(c, ring);
    addEventListener('mousemove', (e) => { c.style.left = (e.clientX - 3) + 'px'; c.style.top = (e.clientY - 2) + 'px'; }, true);
    addEventListener('mousedown', (e) => {
      ring.style.transition = 'none'; ring.style.left = e.clientX + 'px'; ring.style.top = e.clientY + 'px';
      ring.style.opacity = '1'; ring.style.transform = 'scale(.4)';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        ring.style.transition = 'transform .35s ease-out,opacity .45s ease-out';
        ring.style.opacity = '0'; ring.style.transform = 'scale(1.3)';
      }));
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', make); else make();
})();`;

class Pointer {
  private x = -50;
  private y = -50;
  constructor(private readonly page: Page) {}

  async moveTo(x: number, y: number, seconds = 0.6): Promise<void> {
    const steps = Math.max(8, Math.round(seconds * 60));
    const [x0, y0] = [this.x < 0 ? x + 160 : this.x, this.y < 0 ? y + 120 : this.y];
    for (let i = 1; i <= steps; i += 1) {
      const k = i / steps;
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // ease in-out
      await this.page.mouse.move(x0 + (x - x0) * e, y0 + (y - y0) * e);
      await sleep(seconds / steps);
    }
    [this.x, this.y] = [x, y];
  }

  async moveToElement(selector: string, seconds = 0.6, dx = 0.5, dy = 0.5): Promise<{ x: number; y: number }> {
    const box = (await this.page.locator(selector).first().boundingBox())!;
    const x = box.x + box.width * dx;
    const y = box.y + box.height * dy;
    await this.moveTo(x, y, seconds);
    return { x, y };
  }

  async click(selector: string, seconds = 0.6): Promise<void> {
    await this.moveToElement(selector, seconds);
    await this.page.mouse.down();
    await sleep(0.08);
    await this.page.mouse.up();
  }

  /** Drag a range input's thumb to a value. */
  async dragRange(selector: string, value: number, seconds = 0.9): Promise<void> {
    const el = this.page.locator(selector);
    const box = (await el.boundingBox())!;
    const [min, max, current] = await el.evaluate((input: HTMLInputElement) => [Number(input.min), Number(input.max), Number(input.value)]);
    const thumb = 8; // half the thumb width: the thumb travels inside the track
    const xFor = (v: number): number => box.x + thumb + ((v - min) / (max - min)) * (box.width - 2 * thumb);
    const y = box.y + box.height / 2;
    await this.moveTo(xFor(current), y, 0.5);
    await this.page.mouse.down();
    const steps = Math.round(seconds * 40);
    for (let i = 1; i <= steps; i += 1) {
      await this.page.mouse.move(xFor(current) + (xFor(value) - xFor(current)) * (i / steps), y);
      await sleep(seconds / steps);
    }
    await this.page.mouse.up();
    this.x = xFor(value);
  }

  async away(): Promise<void> {
    await this.page.mouse.move(-40, -40);
    [this.x, this.y] = [-50, -50];
  }
}

// ------------------------------------------------------------------ session

function prepareExtension(): string {
  const dir = resolve(BUILD, 'ext');
  rmSync(dir, { recursive: true, force: true });
  cpSync(resolve(ROOT, 'dist'), dir, { recursive: true });
  const manifestPath = resolve(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  // Stands in for clicking the toolbar icon (activeTab), which automation cannot do.
  manifest.host_permissions = [...manifest.host_permissions, 'http://localhost/*'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return dir;
}

async function main(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const extDir = prepareExtension();
  const context: BrowserContext = await chromium.launchPersistentContext(resolve(BUILD, `profile-${Date.now()}`), {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    viewport: PAGE_SIZE,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars'],
  });
  await context.addInitScript(CURSOR_SCRIPT);

  const page = await context.newPage();
  await page.goto(`${SITE}#morning-light`);
  await page.waitForFunction(() => Boolean(document.querySelector('video')?.currentSrc));
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(worker.url()).host;

  const popup = await context.newPage();
  await popup.setViewportSize(POPUP_SIZE);
  await popup.addInitScript(() => {
    // The popup reads "the active tab"; point it at the demo page tab.
    const original = chrome.tabs.query.bind(chrome.tabs);
    (chrome.tabs as any).query = (info: chrome.tabs.QueryInfo) => (info.active ? original({ url: 'http://localhost/*' }) : original(info));
  });
  await popup.goto(`chrome-extension://${extId}/src/popup/index.html`);
  await popup.waitForTimeout(1500);

  const tabMessage = (message: unknown): Promise<any> =>
    popup.evaluate(async (msg) => {
      const [tab] = await chrome.tabs.query({ url: 'http://localhost/*' });
      return chrome.tabs.sendMessage(tab!.id!, msg);
    }, message);
  await tabMessage({ type: 'ENABLE_KEY_DETECTION' }).catch(() => undefined);

  const pagePointer = new Pointer(page);
  const popupPointer = new Pointer(popup);
  const pageCast = await screencast(page, 'page');
  const popupCast = await screencast(popup, 'popup');

  // Timeline: what the page plays and at what pitch, sampled every 100 ms.
  const samples: Array<{ t: number; src: string; time: number; paused: boolean; semitones: number; cents: number }> = [];
  let pitch = { semitones: 0, cents: 0 };
  let sampling = true;
  const pitchPoll = (async () => {
    while (sampling) {
      const s = await tabMessage({ type: 'GET_STATE' }).catch(() => null);
      if (s?.payload) pitch = { semitones: s.payload.semitones ?? 0, cents: s.payload.fineTuneCents ?? 0 };
      await sleep(0.1);
    }
  })();
  const mediaPoll = (async () => {
    while (sampling) {
      const m = await page
        .evaluate(() => {
          const v = document.querySelector('video');
          return v ? { src: v.currentSrc.split('/').pop() ?? '', time: v.currentTime, paused: v.paused || v.readyState < 3 } : null;
        })
        .catch(() => null);
      if (m) samples.push({ t: now(), ...m, ...pitch });
      await sleep(0.1);
    }
  })();

  const scenes: Array<{ id: string; start: number; end: number; layout: string }> = [];
  async function scene(id: string, layout: string, run: (at: (s: number) => Promise<void>, line: (i: number) => number) => Promise<void>): Promise<void> {
    const timing = timings[id]!;
    const start = now();
    const at = async (s: number): Promise<void> => {
      const wait = start + s - now();
      if (wait > 0) await sleep(wait);
    };
    const line = (i: number): number => timing.lines[i]![0];
    log(`scene ${id} (${timing.seconds.toFixed(1)} s)`);
    await run(at, line);
    await at(timing.seconds + 0.5 + (HOLD[id] ?? 0));
    scenes.push({ id, start, end: now(), layout });
  }

  /** Scroll the popup smoothly (stepped here: smooth scrolling is unreliable in a background page). */
  const popupScroll = async (selector: string | null): Promise<void> => {
    const [from, to] = await popup.evaluate((sel) => {
      const el = document.scrollingElement!;
      const top = sel ? document.querySelector(sel)!.getBoundingClientRect().top + el.scrollTop - 12 : 0;
      return [el.scrollTop, Math.min(top, el.scrollHeight - el.clientHeight)];
    }, selector);
    for (let i = 1; i <= 24; i += 1) {
      const k = i / 24;
      const y = from + (to - from) * (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
      await popup.evaluate((top) => document.scrollingElement!.scrollTo(0, top), y);
      await sleep(0.025);
    }
  };
  const play = (from?: number): Promise<void> =>
    page.evaluate(async (t) => {
      const v = document.querySelector('video')!;
      if (t !== undefined) v.currentTime = t;
      await v.play();
    }, from);

  // ---- off camera: start Morning Light a little way in
  await play(18);
  await sleep(2);

  await scene('hook', 'popup-zoom', async (at, line) => {
    await at(line(1));
    await popupPointer.dragRange('#semitones', -2, 1.2);
  });

  // reset off camera
  await popup.click('#reset-pitch');
  await pagePointer.away();
  await popupPointer.away();
  await play(12); // the verse: piano, bass and drums
  await sleep(1.5);

  await scene('live', 'browser', async (at, line) => {
    await at(line(0) + 2.2);
    await popupPointer.moveToElement('#semitones', 0.8);
    await at(line(1));
    await popupPointer.dragRange('#semitones', 2, 0.8);
    await at(line(2));
    await popupPointer.dragRange('#semitones', -3, 1.1);
  });

  await scene('memory', 'browser', async (at, line) => {
    await at(line(0) + 1.6);
    await popupPointer.dragRange('#fine-tune', 20, 0.8);
    await at(line(1));
    await popupPointer.click('#reset-pitch', 0.7);
    await at(line(1) + 2.0);
    await popupPointer.dragRange('#semitones', -2, 0.8);
    await at(line(2) + 0.8);
    await popupPointer.away();
    await page.reload();
    await page.waitForFunction(() => Boolean(document.querySelector('video')?.currentSrc));
    await sleep(0.6);
    await pagePointer.click('video', 0.7);
    await sleep(0.4);
    await page.evaluate(() => document.querySelector('video')!.play());
    await sleep(0.5);
    await popup.reload(); // re-opening the popup
    await tabMessage({ type: 'ENABLE_KEY_DETECTION' }).catch(() => undefined);
  });

  await scene('detect', 'browser', async (at, line) => {
    await popupScroll('#key-section');
    await at(line(0) + 0.6);
    await pagePointer.click('.track[data-slug="night-drive"]', 0.8);
    await tabMessage({ type: 'ENABLE_KEY_DETECTION' }).catch(() => undefined);
    await pagePointer.away();
    await at(line(2) - 0.4);
    await popupPointer.click('#target-key', 0.7);
    await popup.selectOption('#target-key', 'D minor');
    await at(line(3) + 2.2);
    await popupPointer.click('#apply-target-key', 0.7);
  });

  await scene('download', 'browser', async (at, line) => {
    await popupScroll(null);
    await popupPointer.away();
    await pagePointer.moveTo(900, 500, 0.4);
    await page.mouse.wheel(0, 640);
    await at(line(0) + 3.0);
    await page.mouse.wheel(0, -640);
    await pagePointer.away();
    await at(line(1) - 0.3);
    await popupPointer.click('#site-always', 0.7);
    await at(line(2) - 0.2);
    await popupScroll('#export-section');
    await sleep(0.8);
    await popupPointer.moveToElement('#start-export', 0.7);
    await at(line(2) + 3.0);
    await popupPointer.click('#start-video-export', 0.6);
    await popupPointer.away();
  });

  await scene('fast', 'popup-zoom', async (at, line) => {
    await popupScroll('#export-section');
    await at(line(1));
    await popupPointer.moveToElement('#use-fast-mode', 0.8);
  });

  sampling = false;
  await Promise.all([pitchPoll, mediaPoll]);
  await pageCast.cdp.send('Page.stopScreencast');
  await popupCast.cdp.send('Page.stopScreencast');
  writeFileSync(resolve(OUT, 'page/frames.json'), JSON.stringify(pageCast.frames));
  writeFileSync(resolve(OUT, 'popup/frames.json'), JSON.stringify(popupCast.frames));
  // The in-browser MP4 records the song in real time: wait for it to be saved.
  let downloads: chrome.downloads.DownloadItem[] = [];
  for (let i = 0; i < 180; i += 1) {
    downloads = await popup.evaluate(() => chrome.downloads.search({ orderBy: ['-startTime'], limit: 3 }));
    if (downloads.some((d) => d.state === 'complete')) break;
    await sleep(1);
  }
  // Keep the downloaded file (Playwright deletes its download folder when the browser closes).
  const saved = downloads.find((d) => d.state === 'complete');
  if (saved) cpSync(saved.filename, resolve(OUT, 'download.mp4'));
  writeFileSync(resolve(OUT, 'events.json'), JSON.stringify({ scenes, samples, downloads }, null, 2));
  log(`frames: page ${pageCast.frames.length}, popup ${popupCast.frames.length}; downloads:`, downloads.map((d) => `${d.filename} ${d.state}`));
  await context.close();
}

main().catch((error: unknown) => {
  console.error('[record] ERROR', error);
  process.exitCode = 1;
});
