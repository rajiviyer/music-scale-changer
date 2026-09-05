/**
 * Load the unpacked extension in Chrome and exercise export messaging.
 * Run: node spikes/export-debug.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distPath = resolve(__dirname, '../dist');
const chromePath = process.env.CHROME_PATH ?? '/usr/bin/google-chrome-stable';
const testUrl = process.env.TEST_YT_URL ?? 'https://www.youtube.com/watch?v=tegg6E8D-HE';

const userDataDir = resolve(__dirname, '.chrome-export-debug-profile');
mkdirSync(userDataDir, { recursive: true });

const logs = [];

function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  logs.push(line);
  console.log(line);
}

const browser = await puppeteer.launch({
  headless: false,
  executablePath: chromePath,
  userDataDir,
  args: [
    `--disable-extensions-except=${distPath}`,
    `--load-extension=${distPath}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
  ],
  defaultViewport: { width: 1280, height: 900 },
});

try {
  await new Promise((r) => setTimeout(r, 2000));

  const targets = browser.targets();
  log('Targets:', targets.map((t) => `${t.type()}:${t.url()}`).join('\n  '));

  const swTarget = targets.find((t) => t.type() === 'service_worker' && t.url().includes('chrome-extension://'));
  if (!swTarget) {
    throw new Error('Extension service worker not found');
  }
  const sw = await swTarget.worker();
  log('Service worker URL:', sw.url());

  const page = await browser.newPage();
  page.on('console', (msg) => log(`[page:${msg.type()}]`, msg.text()));
  await page.goto(testUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 5000));

  const tabId = await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0]?.id ?? null;
  });
  log('Active tab id:', tabId);

  const ping = await sw.evaluate(async (id) => {
    try {
      return await chrome.tabs.sendMessage(id, { type: 'PING' });
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }, tabId);
  log('PING content script:', ping);

  const state = await sw.evaluate(async (id) => {
    try {
      return await chrome.tabs.sendMessage(id, { type: 'GET_STATE' });
    } catch (error) {
      return { error: String(error) };
    }
  }, tabId);
  log('GET_STATE:', JSON.stringify(state, null, 2));

  const exportStart = await sw.evaluate(async (id) => {
    try {
      return await chrome.runtime.sendMessage({
        type: 'START_AUDIO_EXPORT',
        payload: { tabId: id },
      });
    } catch (error) {
      return { error: String(error) };
    }
  }, tabId);
  log('START_AUDIO_EXPORT:', JSON.stringify(exportStart, null, 2));

  await new Promise((r) => setTimeout(r, 3000));

  const stateAfter = await sw.evaluate(async (id) => {
    try {
      return await chrome.tabs.sendMessage(id, { type: 'GET_STATE' });
    } catch (error) {
      return { error: String(error) };
    }
  }, tabId);
  log('GET_STATE after export:', JSON.stringify(stateAfter, null, 2));

  const offscreenTargets = browser.targets().filter((t) => t.url().includes('offscreen'));
  log('Offscreen targets:', offscreenTargets.map((t) => t.url()).join(', ') || '(none)');

  const overlay = await page.evaluate(() => {
    const el = document.querySelector('#msc-export-overlay');
    return el ? el.textContent : null;
  });
  log('Export overlay text:', overlay);

  const videoState = await page.evaluate(() => {
    const video = document.querySelector('video');
    return video
      ? { currentTime: video.currentTime, paused: video.paused, duration: video.duration }
      : null;
  });
  log('Video state:', videoState);

  writeFileSync(resolve(__dirname, 'export-debug.log'), logs.join('\n'));
  log('\nWrote spikes/export-debug.log');
} finally {
  await browser.close();
}
