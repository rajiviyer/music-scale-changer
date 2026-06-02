import type { Message, PlayerStatePayload } from '../shared/messages';
import { CONNECTION_LABELS } from '../shared/messages';
import { isYouTubeWatchUrl } from '../shared/content-script';
import {
  formatTransposition,
  getMaxSemitones,
  loadGlobalSettings,
  type GlobalSettings,
} from '../shared/storage';

const connectionEl = document.querySelector<HTMLParagraphElement>('#connection-state')!;
const videoMetaEl = document.querySelector<HTMLElement>('#video-meta')!;
const videoTitleEl = document.querySelector<HTMLParagraphElement>('#video-title')!;
const videoChannelEl = document.querySelector<HTMLParagraphElement>('#video-channel')!;
const pitchControlsEl = document.querySelector<HTMLElement>('#pitch-controls')!;
const tabCaptureSectionEl = document.querySelector<HTMLElement>('#tab-capture-section')!;
const transpositionEl = document.querySelector<HTMLOutputElement>('#transposition-label')!;
const semitonesEl = document.querySelector<HTMLInputElement>('#semitones')!;
const semitonesValueEl = document.querySelector<HTMLOutputElement>('#semitones-value')!;
const fineTuneEl = document.querySelector<HTMLInputElement>('#fine-tune')!;
const fineTuneValueEl = document.querySelector<HTMLOutputElement>('#fine-tune-value')!;
const statusMessageEl = document.querySelector<HTMLParagraphElement>('#status-message')!;
const resetBtn = document.querySelector<HTMLButtonElement>('#reset-pitch')!;
const tabCaptureBtn = document.querySelector<HTMLButtonElement>('#enable-tab-capture')!;

let globalSettings: GlobalSettings | null = null;
let applyTimer: number | undefined;
let syncingFromState = false;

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

function updateSliderLimits(): void {
  if (!globalSettings) {
    return;
  }
  const max = getMaxSemitones(globalSettings);
  semitonesEl.min = String(-max);
  semitonesEl.max = String(max);
}

function syncControlsFromState(payload: PlayerStatePayload): void {
  syncingFromState = true;
  semitonesEl.value = String(payload.semitones);
  fineTuneEl.value = String(payload.fineTuneCents);
  semitonesValueEl.textContent = String(payload.semitones);
  fineTuneValueEl.textContent = String(payload.fineTuneCents);
  transpositionEl.textContent = formatTransposition({
    semitones: payload.semitones,
    fineTuneCents: payload.fineTuneCents,
  });
  syncingFromState = false;
}

function renderState(payload: PlayerStatePayload): void {
  connectionEl.textContent =
    payload.statusMessage && payload.connection === 'pitch_unavailable'
      ? payload.statusMessage
      : CONNECTION_LABELS[payload.connection] ?? payload.connection;

  if (payload.video?.title) {
    videoMetaEl.hidden = false;
    videoTitleEl.textContent = payload.video.title;
    videoChannelEl.textContent = payload.video.channel;
  } else {
    videoMetaEl.hidden = true;
  }

  pitchControlsEl.hidden = payload.connection === 'idle';
  tabCaptureSectionEl.hidden = payload.connection !== 'pitch_unavailable';

  syncControlsFromState(payload);

  if (payload.connection === 'connected_direct') {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent =
      currentPitchSemitones(payload) === 0 ? 'Original pitch.' : 'Pitch shift is live.';
  } else if (payload.connection === 'needs_playback') {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent = 'Press Play, then adjust sliders.';
  } else if (payload.connection === 'pitch_unavailable') {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent = 'Refresh the page if pitch controls stay stuck.';
  } else {
    statusMessageEl.hidden = true;
  }

  resetBtn.disabled =
    payload.semitones === 0 && payload.fineTuneCents === 0 && !payload.pitchActive;
}

function currentPitchSemitones(payload: PlayerStatePayload): number {
  return payload.semitones + payload.fineTuneCents / 100;
}

async function refreshState(): Promise<void> {
  try {
    const tab = await queryActiveTab();

    if (!isYouTubeWatchUrl(tab.url)) {
      connectionEl.textContent = 'Open a YouTube watch or Shorts page.';
      videoMetaEl.hidden = true;
      pitchControlsEl.hidden = true;
      tabCaptureSectionEl.hidden = true;
      return;
    }

    const response = await sendTabMessage(tab.id!, { type: 'GET_STATE' } satisfies Message);
    if (response?.type === 'STATE') {
      renderState(response.payload);
      return;
    }

    connectionEl.textContent = 'Could not connect — refresh the YouTube tab.';
  } catch {
    connectionEl.textContent = 'Could not connect — refresh the YouTube tab.';
  }
}

async function applyPitchFromControls(): Promise<void> {
  if (syncingFromState) {
    return;
  }

  const tab = await queryActiveTab();
  if (!isYouTubeWatchUrl(tab.url)) {
    return;
  }

  const semitones = Number(semitonesEl.value);
  const fineTuneCents = Number(fineTuneEl.value);
  semitonesValueEl.textContent = String(semitones);
  fineTuneValueEl.textContent = String(fineTuneCents);
  transpositionEl.textContent = formatTransposition({ semitones, fineTuneCents });

  const response = await sendTabMessage(tab.id!, {
    type: 'SET_PITCH',
    payload: { semitones, fineTuneCents },
  } satisfies Message);

  if (response?.type === 'PITCH_RESULT' && !response.payload.ok) {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent = response.payload.message;
  }

  await refreshState();
}

function scheduleApplyPitch(): void {
  window.clearTimeout(applyTimer);
  applyTimer = window.setTimeout(() => {
    void applyPitchFromControls();
  }, 120);
}

async function init(): Promise<void> {
  globalSettings = await loadGlobalSettings();
  updateSliderLimits();
  await refreshState();
}

semitonesEl.addEventListener('input', scheduleApplyPitch);
fineTuneEl.addEventListener('input', scheduleApplyPitch);

resetBtn.addEventListener('click', () => {
  void (async () => {
    const tab = await queryActiveTab();
    await sendTabMessage(tab.id!, { type: 'RESET_PITCH' } satisfies Message);
    await refreshState();
  })();
});

tabCaptureBtn.addEventListener('click', () => {
  void (async () => {
    const tab = await queryActiveTab();
    const semitones = Number(semitonesEl.value);
    const fineTuneCents = Number(fineTuneEl.value);

    const response = (await chrome.runtime.sendMessage({
      type: 'ENABLE_TAB_CAPTURE',
      payload: { semitones, fineTuneCents, tabId: tab.id! },
    } satisfies Message)) as Message | undefined;

    if (response?.type === 'SPIKE_RESULT') {
      statusMessageEl.hidden = false;
      statusMessageEl.textContent = response.payload.message;
      tabCaptureSectionEl.hidden = response.payload.ok;
    }

    await refreshState();
  })();
});

void init();
