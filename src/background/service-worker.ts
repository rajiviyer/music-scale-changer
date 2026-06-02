import type { Message, SpikeResult } from '../shared/messages';
import { effectivePitchSemitones } from '../shared/storage';
import { ensureYouTubeContentScript, isYouTubeWatchUrl } from '../shared/content-script';

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

async function ensureOffscreenDocument(): Promise<void> {
  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });

  if (existing.length > 0) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK, chrome.offscreen.Reason.USER_MEDIA],
    justification: 'Process pitch-shifted audio and run export encoding off the service worker thread.',
  });
}

async function getTabCaptureStreamId(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      if (chrome.runtime.lastError || !streamId) {
        reject(new Error(chrome.runtime.lastError?.message ?? 'Tab capture stream ID unavailable.'));
        return;
      }
      resolve(streamId);
    });
  });
}

async function muteTabAudio(tabId: number, muted: boolean): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'MUTE_PAGE_AUDIO', payload: { muted } } satisfies Message);
  } catch {
    // Tab may not have content script yet.
  }
}

async function runTabCapture(
  semitones: number,
  fineTuneCents: number,
  tabId: number,
): Promise<SpikeResult> {
  await ensureOffscreenDocument();
  await muteTabAudio(tabId, true);

  const pitchSemitones = effectivePitchSemitones({ semitones, fineTuneCents });
  const streamId = await getTabCaptureStreamId(tabId);

  const response = (await chrome.runtime.sendMessage({
    type: 'PROCESS_TAB_CAPTURE',
    payload: { semitones: pitchSemitones, streamId },
  } satisfies Message)) as Message | undefined;

  if (response?.type === 'SPIKE_RESULT') {
    return response.payload;
  }

  await muteTabAudio(tabId, false);
  return {
    ok: false,
    method: 'tab_capture',
    message: 'Tab capture processing failed.',
  };
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !isYouTubeWatchUrl(tab.url)) {
    return;
  }
  void ensureYouTubeContentScript(tabId);
});

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  if (message.type === 'ENSURE_CONTENT_SCRIPT') {
    void ensureYouTubeContentScript(message.payload.tabId).then((ok) => {
      sendResponse({ ok });
    });
    return true;
  }

  if (message.type === 'ENABLE_TAB_CAPTURE' || message.type === 'RUN_TAB_CAPTURE_SPIKE') {
    const { tabId } = message.payload;
    const semitones = message.payload.semitones;
    const fineTuneCents =
      message.type === 'ENABLE_TAB_CAPTURE' ? message.payload.fineTuneCents : 0;

    void runTabCapture(semitones, fineTuneCents, tabId).then((payload) => {
      sendResponse({ type: 'SPIKE_RESULT', payload });
    });
    return true;
  }

  if (message.type === 'OPEN_OFFSCREEN') {
    void ensureOffscreenDocument().then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});
