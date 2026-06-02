import type { ConnectionState, Message, SpikeResult } from '../shared/messages';
import { isYouTubeWatchUrl } from '../shared/content-script';

const connectionEl = document.querySelector<HTMLParagraphElement>('#connection-state')!;
const metaEl = document.querySelector<HTMLDListElement>('#video-meta')!;
const spikeEl = document.querySelector<HTMLPreElement>('#spike-result')!;
const semitonesEl = document.querySelector<HTMLInputElement>('#semitones')!;

function renderState(payload: {
  connection: ConnectionState;
  video?: { title: string; channel: string; videoId: string; durationSec: number };
  spike?: SpikeResult;
}): void {
  connectionEl.textContent = payload.connection.replaceAll('_', ' ');

  if (payload.video?.title) {
    metaEl.hidden = false;
    metaEl.innerHTML = `
      <dt>Title</dt><dd>${escapeHtml(payload.video.title)}</dd>
      <dt>Channel</dt><dd>${escapeHtml(payload.video.channel)}</dd>
      <dt>Video ID</dt><dd>${escapeHtml(payload.video.videoId || '—')}</dd>
    `;
  } else {
    metaEl.hidden = true;
  }

  if (payload.spike) {
    spikeEl.textContent = JSON.stringify(payload.spike, null, 2);
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function queryActiveTab(): Promise<chrome.tabs.Tab> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error('No active tab.');
  }
  return tab;
}

async function ensureTabContentScript(tabId: number): Promise<boolean> {
  const result = await chrome.runtime.sendMessage({
    type: 'ENSURE_CONTENT_SCRIPT',
    payload: { tabId },
  });
  return Boolean(result?.ok);
}

async function sendTabMessage<T extends Message>(tabId: number, message: T): Promise<Message | undefined> {
  const connected = await ensureTabContentScript(tabId);
  if (!connected) {
    return undefined;
  }
  return chrome.tabs.sendMessage(tabId, message) as Promise<Message | undefined>;
}

async function refreshState(): Promise<void> {
  try {
    const tab = await queryActiveTab();

    if (!isYouTubeWatchUrl(tab.url)) {
      connectionEl.textContent = 'Open a YouTube watch or Shorts page.';
      metaEl.hidden = true;
      return;
    }

    const response = await sendTabMessage(tab.id!, { type: 'GET_STATE' } satisfies Message);

    if (response?.type === 'STATE') {
      renderState(response.payload);
      return;
    }

    connectionEl.textContent = 'Could not connect — reload the extension, then refresh YouTube.';
  } catch {
    connectionEl.textContent = 'Could not connect — reload the extension, then refresh YouTube.';
  }
}

function readSemitones(): number {
  return Number(semitonesEl.value || 0);
}

document.querySelector<HTMLButtonElement>('#run-media-spike')!.addEventListener('click', () => {
  void (async () => {
    try {
      const tab = await queryActiveTab();
      if (!isYouTubeWatchUrl(tab.url)) {
        spikeEl.textContent = 'Open a playing YouTube video first.';
        return;
      }

      const response = await sendTabMessage(tab.id!, {
        type: 'RUN_MEDIA_SPIKE',
        payload: { semitones: readSemitones() },
      } satisfies Message);

      if (response?.type === 'SPIKE_RESULT') {
        spikeEl.textContent = JSON.stringify(response.payload, null, 2);
        await refreshState();
        return;
      }

      spikeEl.textContent = 'Could not reach YouTube tab. Refresh the video page and press Play.';
    } catch (error) {
      spikeEl.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  })();
});

document.querySelector<HTMLButtonElement>('#run-tab-spike')!.addEventListener('click', () => {
  void (async () => {
    try {
      const tab = await queryActiveTab();
      const response = (await chrome.runtime.sendMessage({
        type: 'RUN_TAB_CAPTURE_SPIKE',
        payload: { semitones: readSemitones(), tabId: tab.id! },
      } satisfies Message)) as Message | undefined;

      if (response?.type === 'SPIKE_RESULT') {
        spikeEl.textContent = JSON.stringify(response.payload, null, 2);
      }
    } catch (error) {
      spikeEl.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  })();
});

void refreshState();
