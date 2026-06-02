import type { ConnectionState, Message, SpikeResult } from '../shared/messages';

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

  if (payload.video) {
    metaEl.hidden = false;
    metaEl.innerHTML = `
      <dt>Title</dt><dd>${payload.video.title}</dd>
      <dt>Channel</dt><dd>${payload.video.channel}</dd>
      <dt>Video ID</dt><dd>${payload.video.videoId}</dd>
    `;
  } else {
    metaEl.hidden = true;
  }

  if (payload.spike) {
    spikeEl.textContent = JSON.stringify(payload.spike, null, 2);
  }
}

async function queryActiveTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error('No active tab.');
  }
  return tab.id;
}

async function refreshState(): Promise<void> {
  const tabId = await queryActiveTabId();
  const response = (await chrome.tabs.sendMessage(tabId, { type: 'GET_STATE' } satisfies Message)) as
    | Message
    | undefined;

  if (response?.type === 'STATE') {
    renderState(response.payload);
  } else {
    connectionEl.textContent = 'Open a YouTube watch page and reload if needed.';
  }
}

function readSemitones(): number {
  return Number(semitonesEl.value || 0);
}

document.querySelector<HTMLButtonElement>('#run-media-spike')!.addEventListener('click', async () => {
  const tabId = await queryActiveTabId();
  const response = (await chrome.tabs.sendMessage(tabId, {
    type: 'RUN_MEDIA_SPIKE',
    payload: { semitones: readSemitones() },
  } satisfies Message)) as Message | undefined;

  if (response?.type === 'SPIKE_RESULT') {
    spikeEl.textContent = JSON.stringify(response.payload, null, 2);
    await refreshState();
  }
});

document.querySelector<HTMLButtonElement>('#run-tab-spike')!.addEventListener('click', async () => {
  const tabId = await queryActiveTabId();
  const response = (await chrome.runtime.sendMessage({
    type: 'RUN_TAB_CAPTURE_SPIKE',
    payload: { semitones: readSemitones(), tabId },
  } satisfies Message)) as Message | undefined;

  if (response?.type === 'SPIKE_RESULT') {
    spikeEl.textContent = JSON.stringify(response.payload, null, 2);
  }
});

void refreshState();
