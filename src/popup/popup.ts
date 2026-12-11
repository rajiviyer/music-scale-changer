import type {
  ExportFormat,
  ExportStatePayload,
  KeyDetectionPayload,
  Message,
  PlayerStatePayload,
  VideoMetadata,
} from '../shared/messages';
import { EMPTY_EXPORT_STATE } from '../shared/messages';
import { CONNECTION_LABELS } from '../shared/messages';
import { getPageKind, isSupportedPage, type SiteStatus } from '../shared/content-script';
import { KEY_NAMES, semitonesBetweenKeys, type KeyName } from '../shared/key-detection';
import {
  DEFAULT_GLOBAL_SETTINGS,
  formatTransposition,
  getMaxSemitones,
  loadGlobalSettings,
  type GlobalSettings,
} from '../shared/storage';
import { buildExportFilename } from '../shared/export-utils';
import { clearExportTrace, readExportTrace, traceExport } from '../shared/export-trace';
import {
  NATIVE_EXPORT_STATE_KEY,
  type CompanionStatus,
  type NativeExportState,
} from '../background/native-companion';

const connectionEl = document.querySelector<HTMLParagraphElement>('#connection-state')!;
const videoMetaEl = document.querySelector<HTMLElement>('#video-meta')!;
const videoTitleEl = document.querySelector<HTMLParagraphElement>('#video-title')!;
const videoChannelEl = document.querySelector<HTMLParagraphElement>('#video-channel')!;
const pitchControlsEl = document.querySelector<HTMLElement>('#pitch-controls')!;
const keySectionEl = document.querySelector<HTMLElement>('#key-section')!;
const tabCaptureSectionEl = document.querySelector<HTMLElement>('#tab-capture-section')!;
const transpositionEl = document.querySelector<HTMLOutputElement>('#transposition-label')!;
const semitonesEl = document.querySelector<HTMLInputElement>('#semitones')!;
const semitonesValueEl = document.querySelector<HTMLOutputElement>('#semitones-value')!;
const fineTuneEl = document.querySelector<HTMLInputElement>('#fine-tune')!;
const fineTuneValueEl = document.querySelector<HTMLOutputElement>('#fine-tune-value')!;
const statusMessageEl = document.querySelector<HTMLParagraphElement>('#status-message')!;
const detectedKeyValueEl = document.querySelector<HTMLParagraphElement>('#detected-key-value')!;
const detectedKeyStatusEl = document.querySelector<HTMLParagraphElement>('#detected-key-status')!;
const resetBtn = document.querySelector<HTMLButtonElement>('#reset-pitch')!;
const songKeyEl = document.querySelector<HTMLSelectElement>('#song-key')!;
const targetKeyEl = document.querySelector<HTMLSelectElement>('#target-key')!;
const keyShiftEl = document.querySelector<HTMLParagraphElement>('#key-shift')!;
const applyTargetKeyBtn = document.querySelector<HTMLButtonElement>('#apply-target-key')!;
const siteSectionEl = document.querySelector<HTMLElement>('#site-section')!;
const siteAlwaysRowEl = document.querySelector<HTMLElement>('#site-always-row')!;
const siteAlwaysEl = document.querySelector<HTMLInputElement>('#site-always')!;
const siteHostEl = document.querySelector<HTMLElement>('#site-host')!;
const siteHintEl = document.querySelector<HTMLParagraphElement>('#site-hint')!;
const tabCaptureBtn = document.querySelector<HTMLButtonElement>('#enable-tab-capture')!;
const exportSectionEl = document.querySelector<HTMLElement>('#export-section')!;
const helperStatusEl = document.querySelector<HTMLParagraphElement>('#helper-status')!;
const exportHintEl = document.querySelector<HTMLParagraphElement>('#export-hint')!;
const exportStatusEl = document.querySelector<HTMLParagraphElement>('#export-status')!;
const exportProgressEl = document.querySelector<HTMLElement>('#export-progress')!;
const exportProgressBarEl = document.querySelector<HTMLElement>('#export-progress-bar')!;
const exportProgressPctEl = document.querySelector<HTMLElement>('#export-progress-pct')!;
const exportTraceEl = document.querySelector<HTMLPreElement>('#export-trace')!;
document.body.classList.toggle('debug', localStorage.getItem('msc-debug') === '1');
const startExportBtn = document.querySelector<HTMLButtonElement>('#start-export')!;
const fastModeRowEl = document.querySelector<HTMLElement>('#fast-mode-row')!;
const fastModeEl = document.querySelector<HTMLInputElement>('#use-fast-mode')!;
const startVideoExportBtn = document.querySelector<HTMLButtonElement>('#start-video-export')!;
const cancelExportBtn = document.querySelector<HTMLButtonElement>('#cancel-export')!;

let globalSettings: GlobalSettings = { ...DEFAULT_GLOBAL_SETTINGS };
let applyTimer: number | undefined;
let syncingFromState = false;
let lastPitchSemitones = 0;
let stickyExportError: string | null = null;
let exportUiLock = false;
let companion: CompanionStatus | null = null;
let nativeState: NativeExportState = { status: 'idle', progress: 0, message: '' };
let pageExport: ExportStatePayload = { ...EMPTY_EXPORT_STATE };
/** Which export path the status line follows. */
let lastActivity: 'native' | 'page' | null = null;
const FAST_MODE_STORAGE_KEY = 'msc-use-fast-mode';
/** The video the popup is showing (from the page's last state). */
let currentVideo: VideoMetadata | undefined;
let siteStatus: SiteStatus | null = null;

async function activateContentScript(tabId: number): Promise<void> {
  await sendTabMessage(tabId, { type: 'ACTIVATE' } satisfies Message);
  await sendTabMessage(tabId, { type: 'ENABLE_KEY_DETECTION' } satisfies Message);
}

async function deactivateContentScript(tabId: number): Promise<void> {
  const state = await sendTabMessage(tabId, { type: 'GET_STATE' } satisfies Message);
  if (
    state?.type === 'STATE' &&
    (state.payload.export.status === 'recording' || state.payload.export.status === 'encoding')
  ) {
    return;
  }

  await sendTabMessage(tabId, { type: 'DISABLE_KEY_DETECTION' } satisfies Message);
  if (lastPitchSemitones === 0) {
    await sendTabMessage(tabId, { type: 'DEACTIVATE', payload: { releaseUi: true } } satisfies Message);
  }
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

function showUnavailable(message: string): void {
  connectionEl.textContent = message;
  currentVideo = undefined;
  videoMetaEl.hidden = true;
  pitchControlsEl.hidden = true;
  keySectionEl.hidden = true;
  exportSectionEl.hidden = true;
  tabCaptureSectionEl.hidden = true;
}

function couldNotConnectMessage(url?: string): string {
  if (url?.startsWith('file:')) {
    return 'To use local files, open chrome://extensions → Music Scale Changer → Details and turn on "Allow access to file URLs". Then reload the page.';
  }
  return 'Could not connect — refresh the page and try again.';
}

// ---- Key picker -------------------------------------------------------------

function keyMode(key: string): 'major' | 'minor' {
  return key.endsWith('minor') ? 'minor' : 'major';
}

function populateKeySelects(): void {
  for (const key of KEY_NAMES) {
    songKeyEl.add(new Option(key, key));
  }
  fillTargetOptions(undefined);
}

/** Transposing keeps major/minor, so offer targets of the song's mode (all 24 until it is known). */
function fillTargetOptions(songKey: KeyName | undefined): void {
  const mode = songKey ? keyMode(songKey) : null;
  const wanted = KEY_NAMES.filter((key) => !mode || keyMode(key) === mode);
  const current = [...targetKeyEl.options].slice(1).map((option) => option.value);
  if (current.length === wanted.length && current.every((value, i) => value === wanted[i])) {
    return;
  }
  const selected = targetKeyEl.value;
  targetKeyEl.length = 1;
  for (const key of wanted) {
    targetKeyEl.add(new Option(key, key));
  }
  targetKeyEl.value = wanted.includes(selected as KeyName) ? selected : '';
}

function formatShift(semitones: number): string {
  if (semitones === 0) {
    return 'no change';
  }
  const unit = Math.abs(semitones) === 1 ? 'semitone' : 'semitones';
  return `${semitones > 0 ? '+' : '−'}${Math.abs(semitones)} ${unit}`;
}

function renderKeyControls(key: KeyDetectionPayload): void {
  const songKey = (key.manualKey ?? (key.status === 'ready' || key.status === 'low_confidence' ? key.detectedKey : undefined)) as
    | KeyName
    | undefined;

  // Don't fight the user while a list is open.
  if (document.activeElement !== songKeyEl) {
    songKeyEl.value = key.manualKey ?? '';
  }
  fillTargetOptions(songKey);
  if (document.activeElement !== targetKeyEl) {
    targetKeyEl.value = key.targetKey && [...targetKeyEl.options].some((o) => o.value === key.targetKey) ? key.targetKey : '';
  }

  const target = (targetKeyEl.value || undefined) as KeyName | undefined;
  if (!songKey) {
    keyShiftEl.textContent = 'Play the video to detect its key, or pick the song key.';
  } else if (!target) {
    keyShiftEl.textContent = `Song is in ${songKey}. Choose the key you want.`;
  } else {
    keyShiftEl.textContent = `${songKey} → ${target}: ${formatShift(semitonesBetweenKeys(songKey, target))}`;
  }
  applyTargetKeyBtn.disabled = !songKey || !target;
}

async function sendToActiveTab(message: Message): Promise<Message | undefined> {
  const tab = await queryActiveTab();
  return sendTabMessage(tab.id!, message);
}

songKeyEl.addEventListener('change', () => {
  void sendToActiveTab({ type: 'SET_MANUAL_KEY', payload: { manualKey: songKeyEl.value || null } }).then(refreshState);
});

targetKeyEl.addEventListener('change', () => {
  void sendToActiveTab({ type: 'SET_TARGET_KEY', payload: { targetKey: targetKeyEl.value || null } }).then(refreshState);
});

applyTargetKeyBtn.addEventListener('click', () => {
  void (async () => {
    applyTargetKeyBtn.disabled = true;
    const response = await sendToActiveTab({ type: 'APPLY_TARGET_KEY' });
    if (response?.type === 'PITCH_RESULT' && !response.payload.ok) {
      statusMessageEl.hidden = false;
      statusMessageEl.textContent = response.payload.message;
    }
    await refreshState();
  })();
});

// ---- Your own sites ---------------------------------------------------------

async function refreshSiteStatus(url: string): Promise<void> {
  if (getPageKind(url) !== 'web') {
    siteSectionEl.hidden = true;
    return;
  }
  siteStatus = (await chrome.runtime.sendMessage({ type: 'GET_SITE_STATUS', payload: { url } } satisfies Message)) as SiteStatus;
  siteSectionEl.hidden = false;
  if (!siteStatus.pattern) {
    siteAlwaysRowEl.hidden = true;
    siteHintEl.hidden = false;
    siteHintEl.textContent = url.startsWith('file:')
      ? 'Local file: the extension works while this popup is used, but audio may be blocked. For full support, open the page from a web server.'
      : '';
    return;
  }
  siteAlwaysRowEl.hidden = false;
  siteHostEl.textContent = new URL(url).hostname;
  siteAlwaysEl.checked = siteStatus.enabled;
}

siteAlwaysEl.addEventListener('change', () => {
  void (async () => {
    const tab = await queryActiveTab();
    const pattern = siteStatus?.pattern;
    if (!pattern || !tab.url) {
      return;
    }
    if (siteAlwaysEl.checked) {
      // The service worker registers the script when the permission is granted (survives the popup closing).
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (granted) {
        await chrome.runtime.sendMessage({ type: 'SET_SITE_ENABLED', payload: { url: tab.url, enabled: true } } satisfies Message);
      }
    } else {
      await chrome.runtime.sendMessage({ type: 'SET_SITE_ENABLED', payload: { url: tab.url, enabled: false } } satisfies Message);
      await chrome.permissions.remove({ origins: [pattern] }).catch(() => false);
    }
    await refreshSiteStatus(tab.url);
  })();
});

/** Fast mode needs a link the companion can download: the YouTube page, or the video file itself. */
function canUseFastModeFor(video: VideoMetadata | undefined): boolean {
  return !video || video.site === 'youtube' || Boolean(video.sourceUrl);
}

function updateSliderLimits(): void {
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

function formatAutoDetectedKey(key: KeyDetectionPayload): string {
  if (key.status === 'idle' || key.status === 'analyzing') {
    return '—';
  }
  if (!key.detectedKey) {
    return '—';
  }
  const confidence = key.confidence > 0 ? ` (${key.confidence}%)` : '';
  return `${key.detectedKey}${confidence}`;
}

function formatKeyStatus(key: KeyDetectionPayload): string {
  if (key.status === 'idle') {
    return 'Play video to analyze key';
  }
  if (key.status === 'analyzing') {
    return 'Analyzing… needs ~10s of audio';
  }
  if (!key.detectedKey) {
    return 'Could not detect key yet';
  }
  if (key.status === 'low_confidence') {
    return 'Low confidence — result may be inaccurate';
  }
  return 'Auto-detected from audio';
}

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function renderExportTrace(lines: string[]): void {
  exportTraceEl.textContent =
    lines.length > 0 ? lines.join('\n') : '(start a download to record steps here)';
}

async function showExportTrace(): Promise<void> {
  renderExportTrace(await readExportTrace());
}


async function refreshCompanionStatus(): Promise<void> {
  try {
    companion = (await chrome.runtime.sendMessage({ type: 'GET_COMPANION_STATUS' } satisfies Message)) as
      | CompanionStatus
      | undefined ?? null;
  } catch {
    companion = { installed: false, ready: false, message: 'Companion app not installed.' };
  }
  renderExportSection();
}

async function refreshNativeState(): Promise<void> {
  const stored = await chrome.storage.session.get(NATIVE_EXPORT_STATE_KEY);
  const next = stored[NATIVE_EXPORT_STATE_KEY] as NativeExportState | undefined;
  if (next) {
    nativeState = next;
  }
  renderExportSection();
}

function useFastMode(): boolean {
  return Boolean(companion?.ready) && fastModeEl.checked && canUseFastModeFor(currentVideo);
}

/** Why neither download path can work for this video, if so. */
function downloadBlockedReason(): string | undefined {
  return useFastMode() ? undefined : currentVideo?.audioBlockedReason;
}

function renderModeLine(): void {
  if (!companion) {
    helperStatusEl.dataset.state = 'checking';
    helperStatusEl.textContent = 'Checking for the companion app…';
    fastModeRowEl.hidden = true;
    exportHintEl.hidden = true;
    return;
  }

  fastModeRowEl.hidden = !companion.ready;
  if (companion.ready && fastModeEl.checked && !canUseFastModeFor(currentVideo)) {
    helperStatusEl.dataset.state = 'offline';
    helperStatusEl.textContent = 'This video is streamed (no direct file), so it is recorded while it plays.';
  } else if (companion.ready && fastModeEl.checked) {
    helperStatusEl.dataset.state = 'online';
    helperStatusEl.textContent = '⚡ Fast mode: downloads take about a minute.';
  } else {
    helperStatusEl.dataset.state = 'offline';
    helperStatusEl.textContent = companion.installed && !companion.ready
      ? companion.message
      : 'Downloads are recorded while the video plays, so they take as long as the video.';
  }
  exportHintEl.hidden = companion.installed;
}

function formatPageExportStatus(exportState: ExportStatePayload): string {
  if (exportState.status === 'idle') {
    return 'Ready.';
  }
  if (exportState.status === 'recording' && exportState.totalSec > 0) {
    return `Recording ${formatTime(exportState.elapsedSec)} / ${formatTime(exportState.totalSec)} — keep this tab open`;
  }
  return exportState.message ?? exportState.status;
}

function setProgress(percent: number | null): void {
  if (percent === null) {
    exportProgressEl.hidden = true;
    return;
  }
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  exportProgressEl.hidden = false;
  exportProgressBarEl.style.width = `${clamped}%`;
  exportProgressPctEl.textContent = `${clamped}%`;
}

function renderExportSection(): void {
  renderModeLine();

  const nativeBusy = nativeState.status === 'running';
  const pageBusy = pageExport.status === 'recording' || pageExport.status === 'encoding';
  const busy = nativeBusy || pageBusy || exportUiLock;

  startExportBtn.hidden = busy;
  startVideoExportBtn.hidden = busy;
  const blocked = downloadBlockedReason();
  startExportBtn.disabled = Boolean(blocked);
  startVideoExportBtn.disabled = Boolean(blocked);
  cancelExportBtn.hidden = !(nativeBusy || pageExport.status === 'recording');
  fastModeEl.disabled = busy;
  exportSectionEl.classList.toggle('export-busy', busy);

  if (exportUiLock && !nativeBusy && !pageBusy) {
    exportStatusEl.textContent = 'Starting…';
    exportStatusEl.dataset.state = 'recording';
    setProgress(null);
    return;
  }

  if (stickyExportError && !busy) {
    exportStatusEl.textContent = stickyExportError;
    exportStatusEl.dataset.state = 'error';
    setProgress(null);
    return;
  }

  if (nativeBusy || (!pageBusy && lastActivity === 'native')) {
    exportStatusEl.textContent = nativeState.message || 'Ready.';
    exportStatusEl.dataset.state = nativeBusy ? 'recording' : nativeState.status;
    setProgress(nativeBusy ? nativeState.progress : null);
    return;
  }

  if (pageBusy || lastActivity === 'page') {
    exportStatusEl.textContent = formatPageExportStatus(pageExport);
    exportStatusEl.dataset.state = pageExport.status;
    setProgress(
      pageExport.status === 'recording' && pageExport.totalSec > 0
        ? (pageExport.elapsedSec / pageExport.totalSec) * 100
        : null,
    );
    return;
  }

  exportStatusEl.textContent = blocked ?? 'Ready — choose MP3 (audio only) or MP4 (video).';
  exportStatusEl.dataset.state = 'idle';
  setProgress(null);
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

  const showPitchControls = payload.connection !== 'idle';
  pitchControlsEl.hidden = !showPitchControls;
  keySectionEl.hidden = false;
  exportSectionEl.hidden = false;
  const exportBusy =
    payload.export.status === 'recording' || payload.export.status === 'encoding';
  tabCaptureSectionEl.hidden = exportBusy || payload.connection !== 'pitch_unavailable';

  currentVideo = payload.video;
  syncControlsFromState(payload);
  lastPitchSemitones = currentPitchSemitones(payload);
  detectedKeyValueEl.textContent = formatAutoDetectedKey(payload.keyDetection);
  detectedKeyStatusEl.textContent = formatKeyStatus(payload.keyDetection);
  renderKeyControls(payload.keyDetection);

  if (payload.connection === 'connected_direct') {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent =
      currentPitchSemitones(payload) === 0 ? 'Original pitch.' : 'Pitch shift is live.';
  } else if (payload.connection === 'needs_playback') {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent = 'Press Play, then adjust sliders.';
  } else if (payload.connection === 'pitch_unavailable') {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent =
      payload.video?.audioBlockedReason ?? 'Refresh the page if pitch controls stay stuck.';
  } else if (payload.connection === 'idle' && payload.video === undefined) {
    statusMessageEl.hidden = false;
    statusMessageEl.textContent = 'No video found on this page yet.';
  } else {
    statusMessageEl.hidden = true;
  }

  resetBtn.disabled =
    payload.semitones === 0 && payload.fineTuneCents === 0 && !payload.pitchActive;

  pageExport = payload.export;
  if (pageExport.status === 'recording' || pageExport.status === 'encoding') {
    lastActivity = 'page';
  }
  renderExportSection();
  void showExportTrace();
}

function currentPitchSemitones(payload: PlayerStatePayload): number {
  return payload.semitones + payload.fineTuneCents / 100;
}

async function refreshState(): Promise<void> {
  try {
    const tab = await queryActiveTab();

    if (!isSupportedPage(tab.url)) {
      showUnavailable('Open a YouTube video, or a web page with a video on it.');
      return;
    }

    const response = await sendTabMessage(tab.id!, { type: 'GET_STATE' } satisfies Message);
    if (response?.type === 'STATE') {
      renderState(response.payload);
      return;
    }

    showUnavailable(couldNotConnectMessage(tab.url));
  } catch {
    showUnavailable('Could not connect — refresh the page and try again.');
  }
}

async function applyPitchFromControls(): Promise<void> {
  if (syncingFromState) {
    return;
  }

  const tab = await queryActiveTab();
  if (!isSupportedPage(tab.url)) {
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

  populateKeySelects();
  const tab = await queryActiveTab();
  if (isSupportedPage(tab.url)) {
    await activateContentScript(tab.id!).catch(() => undefined);
    void refreshSiteStatus(tab.url!);
  }

  fastModeEl.checked = localStorage.getItem(FAST_MODE_STORAGE_KEY) !== 'off';
  await refreshNativeState();
  if (nativeState.status === 'running') {
    lastActivity = 'native';
  }
  await refreshState();
  await showExportTrace();
  void refreshCompanionStatus();
  window.setInterval(() => {
    void refreshState();
    void refreshNativeState();
  }, 1000);

  window.addEventListener('pagehide', () => {
    if (exportUiLock) {
      return;
    }
    void (async () => {
      try {
        const tab = await queryActiveTab();
        if (isSupportedPage(tab.url)) {
          await deactivateContentScript(tab.id!);
        }
      } catch {
        // Popup is closing.
      }
    })();
  });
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


startExportBtn.addEventListener('click', () => {
  void startDownload('mp3');
});

startVideoExportBtn.addEventListener('click', () => {
  void startDownload('mp4');
});

fastModeEl.addEventListener('change', () => {
  localStorage.setItem(FAST_MODE_STORAGE_KEY, fastModeEl.checked ? 'on' : 'off');
  renderExportSection();
});

async function startDownload(format: ExportFormat): Promise<void> {
  stickyExportError = null;
  if (useFastMode()) {
    await startNativeExport(format);
  } else {
    await startBrowserExport(format);
  }
}

async function startNativeExport(format: ExportFormat): Promise<void> {
  lastActivity = 'native';
  exportUiLock = true;
  renderExportSection();

  try {
    const tab = await queryActiveTab();
    if (!isSupportedPage(tab.url) || !tab.url) {
      throw new Error('Open a YouTube video, or a web page with a video on it.');
    }

    await clearExportTrace();
    await traceExport(`popup: clicked Download ${format.toUpperCase()} (fast mode)`);

    const state = await sendTabMessage(tab.id!, { type: 'GET_STATE' } satisfies Message);
    const video = state?.type === 'STATE' ? state.payload.video : undefined;
    const title = video?.title || 'video';
    // YouTube: the page link. Your own page: the video file itself.
    const url = video?.site === 'web' ? video.sourceUrl : tab.url;
    if (!url) {
      throw new Error('This video is streamed, so fast mode cannot download it. Turn off fast mode to record it.');
    }
    const semitones = Number(semitonesEl.value);
    const fineTuneCents = Number(fineTuneEl.value);

    nativeState = { status: 'running', format, progress: 0, message: 'Starting companion app…' };
    await chrome.runtime.sendMessage({
      type: 'START_NATIVE_EXPORT',
      payload: {
        url,
        format,
        semitones,
        fineTuneCents,
        filename: buildExportFilename(title, semitones, fineTuneCents, format),
      },
    } satisfies Message);
  } catch (error) {
    stickyExportError = error instanceof Error ? error.message : String(error);
  } finally {
    exportUiLock = false;
    renderExportSection();
  }
}

async function startBrowserExport(format: ExportFormat): Promise<void> {
  lastActivity = 'page';
  exportUiLock = true;
  renderExportSection();

  try {
    const tab = await queryActiveTab();
    if (!isSupportedPage(tab.url)) {
      throw new Error('Open a YouTube video, or a web page with a video on it.');
    }

    await clearExportTrace();
    await traceExport(`popup: clicked Download ${format.toUpperCase()} (in-browser recording)`);
    renderExportTrace(await readExportTrace());

    await activateContentScript(tab.id!);
    if (format === 'mp3') {
      void chrome.runtime.sendMessage({ type: 'OPEN_OFFSCREEN' } satisfies Message).catch(() => {
        // Offscreen warmup is best-effort; the page will request it again.
      });
    }

    const response = await sendTabMessage(tab.id!, {
      type: 'START_AUDIO_EXPORT',
      payload: { tabId: tab.id!, format },
    } satisfies Message);

    if (response?.type !== 'EXPORT_RESULT') {
      throw new Error('Download failed to start — refresh the YouTube tab and try again.');
    }
    if (!response.payload.ok) {
      throw new Error(response.payload.message);
    }
  } catch (error) {
    stickyExportError = error instanceof Error ? error.message : String(error);
  } finally {
    exportUiLock = false;
  }

  await refreshState();
  await showExportTrace();
}

cancelExportBtn.addEventListener('click', () => {
  void (async () => {
    if (nativeState.status === 'running') {
      await chrome.runtime.sendMessage({ type: 'CANCEL_NATIVE_EXPORT' } satisfies Message);
      await refreshNativeState();
      return;
    }

    const tab = await queryActiveTab();
    await chrome.runtime.sendMessage({
      type: 'CANCEL_AUDIO_EXPORT',
      payload: { tabId: tab.id! },
    } satisfies Message);
    await refreshState();
  })();
});

void init();
