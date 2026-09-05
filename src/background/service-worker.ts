import type { Message } from '../shared/messages';
import { effectivePitchSemitones } from '../shared/storage';
import { ensureYouTubeContentScript, isYouTubeWatchUrl } from '../shared/content-script';

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

let activeExportTabId: number | null = null;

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

async function downloadMp3(buffer: ArrayBuffer, filename: string): Promise<void> {
  const blob = new Blob([buffer], { type: 'audio/mpeg' });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({
      url,
      filename,
      saveAs: true,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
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
    if (sender.tab) {
      void (async () => {
        await ensureOffscreenDocument();
        const response = await new Promise<{ ok?: boolean; message?: string }>((resolve) => {
          chrome.runtime.sendMessage(message, (resp) => {
            const error = chrome.runtime.lastError;
            if (error) {
              resolve({ ok: false, message: error.message });
              return;
            }
            resolve((resp as { ok?: boolean; message?: string } | undefined) ?? { ok: false, message: 'Encoder did not respond.' });
          });
        });
        sendResponse(response);
      })();
      return true;
    }
    return false;
  }

  if (message.type === 'START_AUDIO_EXPORT') {
    const { tabId } = message.payload;
    activeExportTabId = tabId;
    void (async () => {
      const { traceExport } = await import('../shared/export-trace');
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
        await downloadMp3(message.payload.buffer, message.payload.filename);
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
        if (tabId) {
          await notifyExportTab(tabId, { ok: false, message: text });
        }
        sendResponse({ ok: false, message: text });
      }
    })();
    return true;
  }

  return false;
});
