import type { Message, SpikeResult } from '../shared/messages';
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

async function runTabCaptureSpike(semitones: number, tabId: number): Promise<SpikeResult> {
  await ensureOffscreenDocument();
  const streamId = await getTabCaptureStreamId(tabId);

  const response = (await chrome.runtime.sendMessage({
    type: 'PROCESS_TAB_CAPTURE',
    payload: { semitones, streamId },
  } satisfies Message)) as Message | undefined;

  if (response?.type === 'SPIKE_RESULT') {
    return response.payload;
  }

  return {
    ok: false,
    method: 'tab_capture',
    message: 'Offscreen document did not acknowledge tab capture processing.',
  };
}

/** Inject content script when YouTube SPA navigation skipped declarative injection. */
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

  if (message.type === 'RUN_TAB_CAPTURE_SPIKE') {
    void runTabCaptureSpike(message.payload.semitones, message.payload.tabId).then((payload) => {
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
