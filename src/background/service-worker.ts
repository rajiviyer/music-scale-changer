import {
  cancelNativeExport,
  getCompanionStatus,
  recoverInterruptedExport,
  runNativeExport,
} from './native-companion';
import type { Message } from '../shared/messages';
import { traceExport } from '../shared/export-trace';
import { downloadMp3Base64 } from '../shared/export-utils';
import { effectivePitchSemitones } from '../shared/storage';
import {
  ensureYouTubeContentScript,
  getSiteStatus,
  isYouTubeWatchUrl,
  setSiteEnabled,
} from '../shared/content-script';

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

let activeExportTabId: number | null = null;
let creatingOffscreen: Promise<void> | null = null;

async function pingOffscreen(): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'OFFSCREEN_PING' } satisfies Message, (response) => {
      resolve(!chrome.runtime.lastError && Boolean((response as { ok?: boolean } | undefined)?.ok));
    });
  });
}

async function waitForOffscreenReady(attempts = 20): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (await pingOffscreen()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('MP3 encoder page did not become ready.');
}

async function ensureOffscreenDocument(): Promise<void> {
  if (creatingOffscreen) {
    await creatingOffscreen;
  }

  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });

  if (existing.length > 0) {
    await waitForOffscreenReady();
    return;
  }

  creatingOffscreen = (async () => {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK, chrome.offscreen.Reason.USER_MEDIA],
      justification: 'Process pitch-shifted audio and run export encoding off the service worker thread.',
    });
    await waitForOffscreenReady();
  })();

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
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

async function notifyExportTab(tabId: number, payload: { ok: boolean; message: string; filename?: string }): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'EXPORT_RESULT',
      payload,
    } satisfies Message);
  } catch {
    // Tab may have navigated away.
  }
}

async function runTabCapture(
  semitones: number,
  fineTuneCents: number,
  tabId: number,
): Promise<Message> {
  await ensureOffscreenDocument();
  await muteTabAudio(tabId, true);

  const pitchSemitones = effectivePitchSemitones({ semitones, fineTuneCents });
  const streamId = await getTabCaptureStreamId(tabId);

  const response = (await chrome.runtime.sendMessage({
    type: 'PROCESS_TAB_CAPTURE',
    payload: { semitones: pitchSemitones, streamId },
  } satisfies Message)) as Message | undefined;

  if (response?.type === 'SPIKE_RESULT') {
    return { type: 'SPIKE_RESULT', payload: response.payload };
  }

  await muteTabAudio(tabId, false);
  return {
    type: 'SPIKE_RESULT',
    payload: {
      ok: false,
      method: 'tab_capture',
      message: 'Tab capture processing failed.',
    },
  };
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !isYouTubeWatchUrl(tab.url)) {
    return;
  }
  void ensureYouTubeContentScript(tabId);
});

chrome.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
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
      sendResponse(payload);
    });
    return true;
  }

  if (message.type === 'OPEN_OFFSCREEN') {
    void ensureOffscreenDocument().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'EXPORT_ENCODE_BEGIN') {
    if (!sender.tab?.id) {
      return false;
    }

    activeExportTabId = sender.tab.id;

    void (async () => {
      try {
        await ensureOffscreenDocument();
        let lastError = 'Encoder did not respond.';
        for (let i = 0; i < 8; i++) {
          const response = await new Promise<{ ok?: boolean; message?: string }>((resolve) => {
            chrome.runtime.sendMessage(message, (resp) => {
              const error = chrome.runtime.lastError;
              if (error) {
                resolve({ ok: false, message: error.message });
                return;
              }
              resolve(
                (resp as { ok?: boolean; message?: string } | undefined) ?? {
                  ok: false,
                  message: 'Encoder did not respond.',
                },
              );
            });
          });
          if (response.ok) {
            sendResponse(response);
            return;
          }
          lastError = response.message ?? lastError;
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
        sendResponse({ ok: false, message: lastError });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        sendResponse({ ok: false, message: text });
      }
    })();
    return true;
  }

  if (message.type === 'START_AUDIO_EXPORT') {
    const { tabId } = message.payload;
    activeExportTabId = tabId;
    void (async () => {
      try {
        await traceExport('sw:start', `tab ${tabId}`);
        await ensureOffscreenDocument();
        await traceExport('sw:offscreen-ready');
        const connected = await ensureYouTubeContentScript(tabId);
        if (!connected) {
          await traceExport('sw:content-script-missing');
          sendResponse({
            type: 'EXPORT_RESULT',
            payload: { ok: false, message: 'Could not reach YouTube tab. Refresh the page and try again.' },
          });
          return;
        }
        await traceExport('sw:sending-to-tab');
        const response = (await chrome.tabs.sendMessage(tabId, message)) as Message | undefined;
        await traceExport('sw:tab-response', response?.type ?? 'none');
        sendResponse(
          response ?? {
            type: 'EXPORT_RESULT',
            payload: { ok: false, message: 'Export failed to start (no response from page).' },
          },
        );
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        await traceExport('sw:error', text);
        sendResponse({ type: 'EXPORT_RESULT', payload: { ok: false, message: text } });
      }
    })();
    return true;
  }

  if (message.type === 'STOP_AUDIO_EXPORT' || message.type === 'CANCEL_AUDIO_EXPORT') {
    const { tabId } = message.payload;
    void (async () => {
      try {
        const response = (await chrome.tabs.sendMessage(tabId, message)) as Message | undefined;
        sendResponse(response ?? { type: 'EXPORT_RESULT', payload: { ok: false, message: 'Export stop failed.' } });
      } catch {
        sendResponse({ type: 'EXPORT_RESULT', payload: { ok: false, message: 'Tab unavailable.' } });
      }
    })();
    return true;
  }

  if (message.type === 'EXPORT_ENCODE_COMPLETE') {
    const tabId = activeExportTabId;
    activeExportTabId = null;
    void (async () => {
      try {
        await traceExport('sw:encode-complete', message.payload.filename);
        await downloadMp3Base64(message.payload.base64, message.payload.filename);
        if (tabId) {
          await notifyExportTab(tabId, {
            ok: true,
            message: 'MP3 download started.',
            filename: message.payload.filename,
          });
        }
        sendResponse({ ok: true });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        await traceExport('sw:encode-complete-failed', text);
        if (tabId) {
          await notifyExportTab(tabId, { ok: false, message: text });
        }
        sendResponse({ ok: false, message: text });
      }
    })();
    return true;
  }

  if (message.type === 'EXPORT_ENCODE_FAILED') {
    const tabId = activeExportTabId;
    activeExportTabId = null;
    void (async () => {
      await traceExport('sw:encode-failed', message.payload.message);
      if (tabId) {
        await notifyExportTab(tabId, { ok: false, message: message.payload.message });
      }
      sendResponse({ ok: false, message: message.payload.message });
    })();
    return true;
  }

  if (message.type === 'GET_SITE_STATUS') {
    void getSiteStatus(message.payload.url).then(sendResponse, () => sendResponse({ pattern: null, enabled: false }));
    return true;
  }

  if (message.type === 'SET_SITE_ENABLED') {
    void setSiteEnabled(message.payload.url, message.payload.enabled).then(sendResponse, (error: unknown) =>
      sendResponse({ error: error instanceof Error ? error.message : String(error) }),
    );
    return true;
  }

  if (message.type === 'GET_COMPANION_STATUS') {
    void getCompanionStatus().then(sendResponse);
    return true;
  }

  if (message.type === 'START_NATIVE_EXPORT') {
    // Runs in the background; the popup follows progress via chrome.storage.session.
    void runNativeExport(message.payload);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'CANCEL_NATIVE_EXPORT') {
    void cancelNativeExport().then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'mp3-export' || !port.sender?.tab) {
    return;
  }

  if (port.sender.tab.id) {
    activeExportTabId = port.sender.tab.id;
  }

  void (async () => {
    try {
      await ensureOffscreenDocument();
      const encoderPort = chrome.runtime.connect({ name: 'mp3-export' });

      port.onMessage.addListener((message) => {
        try {
          encoderPort.postMessage(message);
        } catch {
          // Offscreen document may have closed.
        }
      });

      const closeBoth = () => {
        try {
          encoderPort.disconnect();
        } catch {
          // ignore
        }
        try {
          port.disconnect();
        } catch {
          // ignore
        }
      };

      port.onDisconnect.addListener(closeBoth);
      encoderPort.onDisconnect.addListener(closeBoth);
    } catch {
      try {
        port.disconnect();
      } catch {
        // ignore
      }
    }
  })();
});

// "Always enable on this site": the popup asks for the site permission; register (or drop) the
// content script here too, in case the popup closed while Chrome showed the permission prompt.
const SITE_PATTERN = /^https?:\/\/[^/*]+\/\*$/;
chrome.permissions.onAdded.addListener(({ origins }) => {
  for (const pattern of origins ?? []) {
    if (SITE_PATTERN.test(pattern) && !pattern.includes('youtube.com')) {
      void setSiteEnabled(pattern, true).catch(() => undefined);
    }
  }
});
chrome.permissions.onRemoved.addListener(({ origins }) => {
  for (const pattern of origins ?? []) {
    if (SITE_PATTERN.test(pattern)) {
      void setSiteEnabled(pattern, false).catch(() => undefined);
    }
  }
});

void recoverInterruptedExport();

void ensureOffscreenDocument().catch((error) => {
  console.warn('[music-scale-changer] offscreen warmup failed:', error);
});
