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

    void loadBoot()
      .then((boot) => boot.handleMessage(message, sendResponse))
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        console.error('[music-scale-changer] content script boot failed:', text);
        sendResponse(
          message.type === 'START_AUDIO_EXPORT'
            ? { type: 'EXPORT_RESULT', payload: { ok: false, message: text } }
            : { ok: false, message: text },
        );
      });
    return true;
  });

  // Only auto-load the heavy module when this video has saved non-zero pitch.
  // On your own sites the script only runs because you enabled it there, so start right away;
  // the saved key for each video is applied when it plays.
  void (async () => {
    if (!location.hostname.endsWith('youtube.com')) {
      const boot = await loadBoot();
      await boot.activate();
      return;
    }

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
