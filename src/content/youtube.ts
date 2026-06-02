import type { Message } from '../shared/messages';
import { getVideoIdFromUrl } from '../shared/content-script';
import {
  effectivePitchSemitones,
  loadGlobalSettings,
  loadVideoSettings,
} from '../shared/storage';

declare global {
  interface Window {
    __mscContentScriptLoaded?: boolean;
  }
}

if (!window.__mscContentScriptLoaded) {
  window.__mscContentScriptLoaded = true;

  type BootModule = typeof import('./youtube-boot');
  let bootPromise: Promise<BootModule> | null = null;

  function loadBoot(): Promise<BootModule> {
    bootPromise ??= import('./youtube-boot');
    return bootPromise;
  }

  chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    void loadBoot().then((boot) => boot.handleMessage(message, sendResponse));
    return true;
  });

  // Only auto-load the heavy module when this video has saved non-zero pitch.
  void (async () => {
    const videoId = getVideoIdFromUrl(location.href);
    if (!videoId) {
      return;
    }

    const global = await loadGlobalSettings();
    const video = await loadVideoSettings(videoId, global);
    if (effectivePitchSemitones(video, global) === 0) {
      return;
    }

    const boot = await loadBoot();
    await boot.activate();
  })();
}
