import type { ConnectionState, Message, PlayerStatePayload, VideoMetadata } from '../shared/messages';
import { EMPTY_KEY_DETECTION } from '../shared/messages';
import { KeyAnalyzer } from '../shared/key-analyzer';
import type { KeyName } from '../shared/key-detection';
import { KEY_NAMES } from '../shared/key-detection';
import {
  clampFineTuneCents,
  clampSemitones,
  effectivePitchSemitones,
  loadGlobalSettings,
  loadVideoSettings,
  saveVideoSettings,
  type GlobalSettings,
} from '../shared/storage';

let activated = false;
let keyDetectionEnabled = false;
let playerObserver: MutationObserver | null = null;

const state = {
  connection: 'idle' as ConnectionState,
  semitones: 0,
  fineTuneCents: 0,
  pitchActive: false,
  audioMode: 'none' as PlayerStatePayload['audioMode'],
  statusMessage: undefined as string | undefined,
  currentVideoId: '',
  targetKey: undefined as KeyName | undefined,
};

let globalSettings: GlobalSettings | null = null;
let activeGraph: {
  dispose: () => void;
  setSemitones: (n: number, options?: { immediate?: boolean }) => void;
} | null = null;
let audioContext: AudioContext | null = null;
let mediaSource: MediaElementAudioSourceNode | null = null;
let analysisSource: MediaStreamAudioSourceNode | null = null;
let analysisStream: MediaStream | null = null;
let analysisVideo: HTMLVideoElement | null = null;
let boundVideo: HTMLVideoElement | null = null;
let observedVideo: HTMLVideoElement | null = null;
let keyAnalyzer: KeyAnalyzer | null = null;
let pitchApplyQueue: Promise<{ ok: boolean; message: string }> = Promise.resolve({
  ok: true,
  message: '',
});
let lifecycleHandlersBound = false;

async function resumeAudioContext(): Promise<void> {
  if (!audioContext || audioContext.state === 'closed') {
    return;
  }
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }
}

async function resumeAudioPipeline(): Promise<void> {
  await resumeAudioContext();

  if (activeGraph) {
    activeGraph.setSemitones(currentPitchSemitones(), { immediate: true });
  }

  if (keyDetectionEnabled && getKeyAnalysisSource() && audioContext) {
    startKeyAnalyzer();
  }
}

function getKeyAnalysisSource(): AudioNode | null {
  return mediaSource ?? analysisSource;
}

function setupDocumentLifecycle(): void {
  if (lifecycleHandlersBound) {
    return;
  }
  lifecycleHandlersBound = true;

  document.addEventListener('visibilitychange', () => {
    void handleVisibilityChange();
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted && activated) {
      void resumeAudioPipeline();
    }
  });
}

async function handleVisibilityChange(): Promise<void> {
  if (!audioContext || audioContext.state === 'closed') {
    return;
  }

  if (document.hidden) {
    stopKeyAnalyzer();
    if (audioContext.state === 'running') {
      await audioContext.suspend();
    }
    return;
  }

  await resumeAudioPipeline();
}

function getVideoElement(): HTMLVideoElement | null {
  return document.querySelector('video.html5-main-video') ?? document.querySelector('video');
}

function getVideoMetadata(): VideoMetadata | undefined {
  const video = getVideoElement();
  if (!video) {
    return undefined;
  }

  const videoId =
    new URLSearchParams(location.search).get('v') ??
    location.pathname.match(/\/shorts\/([^/?]+)/)?.[1] ??
    '';

  const title =
    document.querySelector('h1 yt-formatted-string, h1.title')?.textContent?.trim() ??
    document.title.replace(' - YouTube', '');
  const channel =
    document.querySelector('#channel-name a, ytd-channel-name a')?.textContent?.trim() ?? 'Unknown';

  return {
    videoId,
    title,
    channel,
    durationSec: Number.isFinite(video.duration) ? video.duration : 0,
  };
}

async function ensureGlobalSettings(): Promise<GlobalSettings> {
  if (!globalSettings) {
    globalSettings = await loadGlobalSettings();
  }
  return globalSettings;
}

function currentPitchSemitones(): number {
  return effectivePitchSemitones(
    { semitones: state.semitones, fineTuneCents: state.fineTuneCents },
    globalSettings ?? undefined,
  );
}

function needsAudioPipeline(): boolean {
  return currentPitchSemitones() !== 0 || keyDetectionEnabled;
}

function buildStatePayload(): PlayerStatePayload {
  const keyState = keyAnalyzer?.getState() ?? EMPTY_KEY_DETECTION;
  return {
    connection: state.connection,
    video: getVideoMetadata(),
    semitones: state.semitones,
    fineTuneCents: state.fineTuneCents,
    pitchActive: state.pitchActive,
    audioMode: state.audioMode,
    statusMessage: state.statusMessage,
    keyDetection: {
      status: keyState.status,
      detectedKey: keyState.detectedKey,
      confidence: keyState.confidence,
      targetKey: keyState.targetKey ?? state.targetKey,
      manualKey: keyState.manualKey,
    },
  };
}

function updateConnection(next: ConnectionState, message?: string): void {
  state.connection = next;
  state.statusMessage = message;
}

function stopKeyAnalyzer(): void {
  keyAnalyzer?.stop();
}

function resetKeyAnalyzer(): void {
  keyAnalyzer?.reset();
  keyAnalyzer = null;
}

function startKeyAnalyzer(): void {
  const source = getKeyAnalysisSource();
  if (!keyDetectionEnabled || !audioContext || !source) {
    return;
  }
  keyAnalyzer ??= new KeyAnalyzer();
  if (state.targetKey) {
    keyAnalyzer.setTargetKey(state.targetKey);
  }
  keyAnalyzer.start(audioContext, source);
}

function teardownAnalysisTap(): void {
  try {
    analysisSource?.disconnect();
  } catch {
    // ignore
  }
  analysisSource = null;
  analysisStream?.getTracks().forEach((track) => track.stop());
  analysisStream = null;
  analysisVideo = null;
}

async function ensureSharedAudioContext(): Promise<AudioContext> {
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new AudioContext();
    audioContext.addEventListener('statechange', () => {
      if (
        !document.hidden &&
        audioContext?.state === 'suspended' &&
        boundVideo &&
        !boundVideo.paused
      ) {
        void resumeAudioPipeline();
      }
    });
  }
  await resumeAudioContext();
  return audioContext;
}

async function ensureKeyDetectionTap(video: HTMLVideoElement): Promise<void> {
  if (activeGraph) {
    startKeyAnalyzer();
    return;
  }

  if (analysisVideo === video && analysisSource) {
    startKeyAnalyzer();
    return;
  }

  teardownAnalysisTap();

  const captureStream = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
  if (!captureStream) {
    throw new Error('Key detection requires captureStream support.');
  }

  const context = await ensureSharedAudioContext();
  analysisStream = captureStream.call(video);
  analysisSource = context.createMediaStreamSource(analysisStream);
  analysisVideo = video;
  startKeyAnalyzer();
}

function teardownAudioGraph(): void {
  stopKeyAnalyzer();
  teardownAnalysisTap();

  try {
    activeGraph?.dispose();
    mediaSource?.disconnect();
  } catch {
    // ignore
  }

  activeGraph = null;
  mediaSource = null;
  boundVideo = null;

  if (audioContext) {
    void audioContext.close();
    audioContext = null;
  }

  state.pitchActive = false;
  state.audioMode = 'none';
}

function setPageMuted(muted: boolean): void {
  const video = getVideoElement();
  if (video) {
    video.muted = muted;
  }
}

async function persistPitch(): Promise<void> {
  const settings = await ensureGlobalSettings();
  const meta = getVideoMetadata();
  if (!meta?.videoId) {
    return;
  }
  await saveVideoSettings(
    meta.videoId,
    {
      semitones: state.semitones,
      fineTuneCents: state.fineTuneCents,
      targetKey: state.targetKey,
    },
    settings,
  );
}

async function loadPitchForCurrentVideo(): Promise<void> {
  const settings = await ensureGlobalSettings();
  const meta = getVideoMetadata();
  const videoId = meta?.videoId ?? '';

  if (videoId === state.currentVideoId) {
    return;
  }

  if (!videoId) {
    state.semitones = 0;
    state.fineTuneCents = 0;
    state.targetKey = undefined;
    return;
  }

  state.currentVideoId = videoId;
  const stored = await loadVideoSettings(videoId, settings);
  state.semitones = stored.semitones;
  state.fineTuneCents = stored.fineTuneCents;
  state.targetKey = stored.targetKey as KeyName | undefined;
  keyAnalyzer?.setTargetKey(state.targetKey);
}

async function ensureAudioGraph(video: HTMLVideoElement, pitchSemitones: number): Promise<void> {
  if (boundVideo === video && activeGraph && audioContext && audioContext.state !== 'closed') {
    await resumeAudioContext();
    activeGraph.setSemitones(pitchSemitones);
    if (keyDetectionEnabled) {
      startKeyAnalyzer();
    }
    return;
  }

  teardownAnalysisTap();

  if (boundVideo && boundVideo !== video) {
    teardownAudioGraph();
  }

  const context = await ensureSharedAudioContext();

  mediaSource = context.createMediaElementSource(video);
  boundVideo = video;

  const { createPitchGraph } = await import('../shared/pitch-graph');
  activeGraph = await createPitchGraph(mediaSource, context, {
    semitones: pitchSemitones,
  });

  if (keyDetectionEnabled) {
    startKeyAnalyzer();
  }
}

async function syncAudioPipeline(video: HTMLVideoElement): Promise<void> {
  const pitchSemitones = currentPitchSemitones();

  if (pitchSemitones !== 0 || activeGraph) {
    await ensureAudioGraph(video, pitchSemitones);
    state.pitchActive = pitchSemitones !== 0;
    state.audioMode = 'direct';
    updateConnection('connected_direct');
    return;
  }

  if (keyDetectionEnabled) {
    await ensureKeyDetectionTap(video);
    state.pitchActive = false;
    state.audioMode = 'none';
    updateConnection('connected_direct');
    return;
  }

  state.pitchActive = false;
  state.audioMode = 'none';
  updateConnection('needs_playback');
}

async function handlePlayback(video: HTMLVideoElement): Promise<void> {
  if (!activated || !needsAudioPipeline()) {
    if (activated && video.paused === false) {
      updateConnection('needs_playback');
    }
    return;
  }

  await loadPitchForCurrentVideo();

  try {
    await syncAudioPipeline(video);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateConnection('pitch_unavailable', message);
  }
}

async function applyPitchInternal(): Promise<{ ok: boolean; message: string }> {
  const video = getVideoElement();
  if (!video) {
    updateConnection('error', 'No YouTube video element found.');
    return { ok: false, message: 'No YouTube video element found.' };
  }

  if (video.paused) {
    updateConnection('needs_playback');
    return { ok: false, message: 'Press Play on the video first.' };
  }

  await ensureGlobalSettings();
  const pitchSemitones = currentPitchSemitones();

  if (!needsAudioPipeline()) {
    state.pitchActive = false;
    state.audioMode = 'none';
    updateConnection('needs_playback');
    await persistPitch();
    return { ok: true, message: 'Original pitch.' };
  }

  try {
    if (boundVideo && boundVideo !== video) {
      teardownAudioGraph();
    }

    await syncAudioPipeline(video);
    await persistPitch();
    return {
      ok: true,
      message: pitchSemitones === 0 ? 'Original pitch restored.' : 'Pitch updated.',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (activeGraph && boundVideo === video) {
      try {
        await resumeAudioContext();
        activeGraph.setSemitones(pitchSemitones);
        state.pitchActive = pitchSemitones !== 0;
        state.audioMode = 'direct';
        updateConnection('connected_direct');
        await persistPitch();
        return { ok: true, message: 'Pitch updated.' };
      } catch {
        // fall through
      }
    }

    updateConnection('pitch_unavailable', message);
    return { ok: false, message: `Media hook failed: ${message}` };
  }
}

function applyPitch(): Promise<{ ok: boolean; message: string }> {
  pitchApplyQueue = pitchApplyQueue.then(applyPitchInternal, applyPitchInternal);
  return pitchApplyQueue;
}

async function setPitch(semitones: number, fineTuneCents?: number): Promise<{ ok: boolean; message: string }> {
  const settings = await ensureGlobalSettings();
  state.semitones = clampSemitones(semitones, settings);
  if (fineTuneCents !== undefined) {
    state.fineTuneCents = clampFineTuneCents(fineTuneCents);
  }
  return applyPitch();
}

async function resetPitch(): Promise<{ ok: boolean; message: string }> {
  state.semitones = 0;
  state.fineTuneCents = 0;
  setPageMuted(false);

  if (!keyDetectionEnabled && activeGraph) {
    teardownAudioGraph();
    updateConnection('needs_playback');
    await persistPitch();
    return { ok: true, message: 'Reset to original pitch.' };
  }

  const result = await applyPitch();
  if (result.ok) {
    updateConnection(activeGraph ? 'connected_direct' : 'needs_playback');
  }
  return { ok: true, message: 'Reset to original pitch.' };
}

async function reloadGlobalSettings(): Promise<void> {
  globalSettings = await loadGlobalSettings();
  state.semitones = clampSemitones(state.semitones, globalSettings);
  if (needsAudioPipeline()) {
    await applyPitch();
  }
}

function parseKeyName(value: string | null): KeyName | undefined {
  if (!value) {
    return undefined;
  }
  return KEY_NAMES.includes(value as KeyName) ? (value as KeyName) : undefined;
}

async function applyTargetKey(): Promise<{ ok: boolean; message: string }> {
  keyAnalyzer ??= new KeyAnalyzer();
  const semitones = keyAnalyzer.semitonesToTarget();
  if (semitones === null) {
    return { ok: false, message: 'Select detected and target keys first.' };
  }
  return setPitch(semitones, state.fineTuneCents);
}

function bindVideoEvents(video: HTMLVideoElement): void {
  video.addEventListener('play', () => {
    void handlePlayback(video);
  });

  video.addEventListener('seeked', () => {
    if (activeGraph) {
      activeGraph.setSemitones(currentPitchSemitones(), { immediate: true });
    }
    if (keyDetectionEnabled) {
      stopKeyAnalyzer();
      startKeyAnalyzer();
    }
  });
}

function bindVideo(video: HTMLVideoElement): void {
  if (video === observedVideo) {
    return;
  }
  observedVideo = video;
  bindVideoEvents(video);
  void loadPitchForCurrentVideo().then(() => {
    if (video.paused) {
      updateConnection('needs_playback');
    } else {
      void handlePlayback(video);
    }
  });
}

function stopVideoWatcher(): void {
  playerObserver?.disconnect();
  playerObserver = null;
  observedVideo = null;
}

function watchPlayerRoot(root: Element): void {
  playerObserver?.disconnect();
  playerObserver = new MutationObserver(() => {
    const video = root.querySelector('video');
    if (video) {
      bindVideo(video);
    }
  });
  playerObserver.observe(root, { childList: true, subtree: true });

  const video = root.querySelector('video');
  if (video) {
    bindVideo(video);
  }
}

function watchForVideo(): void {
  const attach = () => {
    const player = document.querySelector('#movie_player');
    if (player) {
      watchPlayerRoot(player);
      return;
    }

    const video = getVideoElement();
    if (video) {
      bindVideo(video);
      return;
    }

    updateConnection('idle');
  };

  attach();
  document.addEventListener('yt-navigate-finish', onNavigateFinish);
}

function onNavigateFinish(): void {
  teardownAudioGraph();
  observedVideo = null;
  state.currentVideoId = '';
  state.targetKey = undefined;
  setPageMuted(false);
  void loadPitchForCurrentVideo().then(() => {
    const player = document.querySelector('#movie_player');
    if (player) {
      watchPlayerRoot(player);
      return;
    }
    const video = getVideoElement();
    if (video) {
      bindVideo(video);
    }
  });
}

export async function activate(): Promise<void> {
  if (activated) {
    return;
  }

  activated = true;
  setupDocumentLifecycle();
  void ensureGlobalSettings();
  watchForVideo();
  await loadPitchForCurrentVideo();

  const video = getVideoElement();
  if (video && !video.paused && needsAudioPipeline()) {
    await handlePlayback(video);
  } else if (video) {
    updateConnection('needs_playback');
  }
}

export function deactivate(releaseUi = true): void {
  keyDetectionEnabled = false;
  stopKeyAnalyzer();

  if (releaseUi && currentPitchSemitones() === 0) {
    stopVideoWatcher();
    document.removeEventListener('yt-navigate-finish', onNavigateFinish);
    teardownAudioGraph();
    activated = false;
    updateConnection('idle');
  }
}

export async function enableKeyDetection(): Promise<void> {
  keyDetectionEnabled = true;
  const video = getVideoElement();
  if (video && !video.paused) {
    await handlePlayback(video);
  }
}

export function disableKeyDetection(): void {
  keyDetectionEnabled = false;
  stopKeyAnalyzer();

  if (currentPitchSemitones() === 0) {
    if (activeGraph) {
      teardownAudioGraph();
    } else {
      teardownAnalysisTap();
      if (audioContext) {
        void audioContext.close();
        audioContext = null;
      }
    }
    updateConnection(activated ? 'needs_playback' : 'idle');
  }
}

export function handleMessage(
  message: Message,
  sendResponse: (response?: unknown) => void,
): boolean {
  if (message.type === 'GET_STATE') {
    sendResponse({ type: 'STATE', payload: buildStatePayload() });
    return false;
  }

  if (message.type === 'ACTIVATE') {
    void activate().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'DEACTIVATE') {
    deactivate(message.payload.releaseUi ?? true);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'ENABLE_KEY_DETECTION') {
    void enableKeyDetection().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'DISABLE_KEY_DETECTION') {
    disableKeyDetection();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'SET_PITCH') {
    void activate()
      .then(() => setPitch(message.payload.semitones, message.payload.fineTuneCents))
      .then((payload) => {
        sendResponse({ type: 'PITCH_RESULT', payload });
      });
    return true;
  }

  if (message.type === 'RESET_PITCH') {
    void resetPitch().then((payload) => {
      sendResponse({ type: 'PITCH_RESULT', payload });
    });
    return true;
  }

  if (message.type === 'GLOBAL_SETTINGS_UPDATED') {
    void reloadGlobalSettings().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'SET_TARGET_KEY') {
    void activate().then(async () => {
      state.targetKey = parseKeyName(message.payload.targetKey);
      keyAnalyzer?.setTargetKey(state.targetKey);
      await persistPitch();
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'SET_MANUAL_KEY') {
    void activate().then(async () => {
      await enableKeyDetection();
      keyAnalyzer ??= new KeyAnalyzer();
      keyAnalyzer.setManualKey(parseKeyName(message.payload.manualKey));
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'APPLY_TARGET_KEY') {
    void activate()
      .then(() => enableKeyDetection())
      .then(() => applyTargetKey())
      .then((payload) => {
        sendResponse({ type: 'PITCH_RESULT', payload });
      });
    return true;
  }

  if (message.type === 'MUTE_PAGE_AUDIO') {
    setPageMuted(message.payload.muted);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'SET_SEMITONES') {
    void activate()
      .then(() => setPitch(message.payload.semitones))
      .then((payload) => {
        sendResponse({ type: 'PITCH_RESULT', payload });
      });
    return true;
  }

  return false;
}
