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
import { PcmCapture } from '../shared/pcm-capture';
import { buildExportFilename, DEFAULT_MP3_KBPS, float32ToBase64, MAX_EXPORT_SECONDS } from '../shared/export-utils';
import { VideoRecording } from '../shared/video-recorder';
import { traceExport } from '../shared/export-trace';
import { EMPTY_EXPORT_STATE, type ExportFormat, type ExportStatePayload } from '../shared/messages';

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
  output: AudioNode;
} | null = null;
let audioContext: AudioContext | null = null;
let mediaSource: MediaElementAudioSourceNode | MediaStreamAudioSourceNode | null = null;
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
let exportRecording: ExportStatePayload = { ...EMPTY_EXPORT_STATE };
let pcmCapture: PcmCapture | null = null;
let exportPort: chrome.runtime.Port | null = null;
let exportProgressTimer: number | null = null;
let exportOverlayHideTimer: number | null = null;
let exportOverlayEl: HTMLElement | null = null;
let encodingTimeoutTimer: number | null = null;

/** Videos that can no longer use createMediaElementSource (one hook per element lifetime). */
const directHookBlocked = new WeakSet<HTMLVideoElement>();

function isMediaElementSource(
  node: AudioNode | null,
): node is MediaElementAudioSourceNode {
  return node instanceof MediaElementAudioSourceNode;
}

function clearEncodingTimeout(): void {
  if (encodingTimeoutTimer !== null) {
    window.clearTimeout(encodingTimeoutTimer);
    encodingTimeoutTimer = null;
  }
}

function startEncodingTimeout(): void {
  clearEncodingTimeout();
  encodingTimeoutTimer = window.setTimeout(() => {
    if (exportRecording.status === 'encoding') {
      void cancelAudioExport('Encoding timed out — refresh the page and try again.');
    }
  }, 120_000);
}

function isExportActive(): boolean {
  return exportRecording.status === 'recording' || exportRecording.status === 'encoding';
}

function formatExportProgress(): string {
  if (exportRecording.status === 'recording' && exportRecording.totalSec > 0) {
    const mins = (n: number) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
    return `Exporting ${mins(exportRecording.elapsedSec)} / ${mins(exportRecording.totalSec)}`;
  }
  return exportRecording.message ?? exportRecording.status;
}

function hideExportOverlay(delayMs = 0): void {
  if (exportOverlayHideTimer !== null) {
    window.clearTimeout(exportOverlayHideTimer);
    exportOverlayHideTimer = null;
  }

  const remove = (): void => {
    exportOverlayEl?.remove();
    exportOverlayEl = null;
  };

  if (delayMs > 0) {
    exportOverlayHideTimer = window.setTimeout(remove, delayMs);
    return;
  }

  remove();
}

function syncExportOverlay(): void {
  if (exportRecording.status === 'idle') {
    hideExportOverlay();
    return;
  }

  if (!exportOverlayEl) {
    const overlay = document.createElement('div');
    overlay.id = 'msc-export-overlay';
    overlay.innerHTML = `
      <p class="msc-export-text"></p>
      <button type="button" class="msc-export-cancel">Cancel export</button>
    `;
    overlay.style.cssText = [
      'position:fixed',
      'bottom:24px',
      'right:24px',
      'z-index:999999',
      'max-width:320px',
      'padding:14px 16px',
      'border-radius:10px',
      'background:rgba(15,15,15,0.94)',
      'color:#f1f1f1',
      'font:500 13px/1.4 system-ui,sans-serif',
      'box-shadow:0 8px 28px rgba(0,0,0,0.45)',
      'border:1px solid rgba(62,166,255,0.35)',
    ].join(';');
    const textEl = overlay.querySelector<HTMLParagraphElement>('.msc-export-text');
    if (textEl) {
      textEl.style.cssText = 'margin:0 0 10px;';
    }
    const cancelBtn = overlay.querySelector<HTMLButtonElement>('.msc-export-cancel');
    if (cancelBtn) {
      cancelBtn.style.cssText = [
        'border:1px solid #555',
        'background:#222',
        'color:#eee',
        'border-radius:6px',
        'padding:6px 10px',
        'cursor:pointer',
        'font:inherit',
      ].join(';');
      cancelBtn.addEventListener('click', () => {
        void cancelAudioExport();
      });
    }
    document.body.appendChild(overlay);
    exportOverlayEl = overlay;
  }

  const textEl = exportOverlayEl.querySelector<HTMLParagraphElement>('.msc-export-text');
  const cancelBtn = exportOverlayEl.querySelector<HTMLButtonElement>('.msc-export-cancel');
  if (textEl) {
    textEl.textContent = formatExportProgress();
  }
  if (cancelBtn) {
    cancelBtn.hidden = !isExportActive() || exportRecording.status === 'encoding';
  }

  if (exportRecording.status === 'done' || exportRecording.status === 'error') {
    hideExportOverlay(8000);
    window.setTimeout(() => {
      if (exportRecording.status === 'done' || exportRecording.status === 'error') {
        exportRecording = { ...EMPTY_EXPORT_STATE };
      }
    }, 8000);
  }
}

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
    if (isExportActive()) {
      return;
    }
    if (audioContext.state === 'running') {
      await audioContext.suspend();
    }
    return;
  }

  await resumeAudioPipeline();
}

const IS_YOUTUBE = location.hostname === 'youtube.com' || location.hostname.endsWith('.youtube.com');

function videoArea(video: HTMLVideoElement): number {
  const rect = video.getBoundingClientRect();
  return rect.width * rect.height;
}

/** YouTube's main player, or on any other page the playing video, else the largest one. */
function getVideoElement(): HTMLVideoElement | null {
  const youtube = document.querySelector<HTMLVideoElement>('video.html5-main-video');
  if (youtube) {
    return youtube;
  }
  const videos = [...document.querySelectorAll('video')];
  if (videos.length <= 1) {
    return videos[0] ?? null;
  }
  return (
    videos.find((video) => !video.paused && !video.ended) ??
    videos.reduce((best, video) => (videoArea(video) > videoArea(best) ? video : best))
  );
}

function videoSourceUrl(video: HTMLVideoElement): URL | null {
  // The src attribute changes the moment a page switches videos; currentSrc follows a little later.
  const src = (video.hasAttribute('src') ? video.src : '') || video.currentSrc || video.querySelector('source')?.src || '';
  if (!src) {
    return null;
  }
  try {
    return new URL(src, location.href);
  } catch {
    return null;
  }
}

/**
 * Browsers silence audio from another site unless that site allows it (CORS), and Chrome treats
 * every local file as its own site. Routing such a video into Web Audio would mute it.
 */
function audioBlockedReason(video: HTMLVideoElement): string | undefined {
  if (IS_YOUTUBE) {
    return undefined;
  }
  const source = videoSourceUrl(video);
  if (!source || source.protocol === 'blob:' || source.protocol === 'data:') {
    return undefined;
  }
  if (location.protocol === 'file:') {
    return 'Chrome blocks audio processing for videos opened as local files. Open the page from a web server instead (for example: pnpm demo).';
  }
  if (source.origin !== location.origin && !video.crossOrigin) {
    return `This video is loaded from ${source.hostname}, which doesn't allow audio processing. Host it on the same site as the page, or add crossorigin to the <video> tag and CORS headers on that server.`;
  }
  return undefined;
}

function getVideoMetadata(): VideoMetadata | undefined {
  const video = getVideoElement();
  if (!video) {
    return undefined;
  }
  const durationSec = Number.isFinite(video.duration) ? video.duration : 0;

  if (IS_YOUTUBE) {
    const videoId =
      new URLSearchParams(location.search).get('v') ??
      location.pathname.match(/\/shorts\/([^/?]+)/)?.[1] ??
      '';
    const title =
      document.querySelector('h1 yt-formatted-string, h1.title')?.textContent?.trim() ??
      document.title.replace(' - YouTube', '');
    const channel =
      document.querySelector('#channel-name a, ytd-channel-name a')?.textContent?.trim() ?? 'Unknown';
    return { videoId, title, channel, durationSec, site: 'youtube' };
  }

  const source = videoSourceUrl(video);
  const fileName = source ? decodeURIComponent(source.pathname.split('/').pop() ?? '') : '';
  const title =
    video.getAttribute('title')?.trim() ||
    video.dataset.title?.trim() ||
    document.title.trim() ||
    fileName.replace(/\.[a-z0-9]+$/i, '') ||
    'video';
  return {
    // Settings are remembered per page + video file.
    videoId: `web:${location.origin}${location.pathname}|${fileName}`,
    title,
    channel: location.hostname || 'Local page',
    durationSec,
    site: 'web',
    sourceUrl: source && (source.protocol === 'http:' || source.protocol === 'https:') ? source.href : undefined,
    audioBlockedReason: audioBlockedReason(video),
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
    export: { ...exportRecording },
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

/** Refuse to route audio the browser would silence (see audioBlockedReason). */
function assertAudioAllowed(video: HTMLVideoElement): void {
  const reason = audioBlockedReason(video);
  if (reason) {
    throw new Error(reason);
  }
}

async function ensureKeyDetectionTap(video: HTMLVideoElement): Promise<void> {
  assertAudioAllowed(video);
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

function releasePitchGraph(): void {
  stopKeyAnalyzer();
  try {
    activeGraph?.dispose();
  } catch {
    // ignore
  }
  activeGraph = null;
  state.pitchActive = false;
  if (!keyDetectionEnabled) {
    state.audioMode = 'none';
  }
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

  if (boundVideo && isMediaElementSource(mediaSource)) {
    directHookBlocked.add(boundVideo);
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
  keyAnalyzer?.clearDetection();
  const stored = await loadVideoSettings(videoId, settings);
  state.semitones = stored.semitones;
  state.fineTuneCents = stored.fineTuneCents;
  state.targetKey = stored.targetKey as KeyName | undefined;
  keyAnalyzer?.setTargetKey(state.targetKey);
}

async function ensureCaptureStreamGraph(
  video: HTMLVideoElement,
  pitchSemitones: number,
): Promise<void> {
  assertAudioAllowed(video);
  releasePitchGraph();

  if (boundVideo && boundVideo !== video) {
    teardownAudioGraph();
  }

  if (boundVideo === video && activeGraph && audioContext && audioContext.state !== 'closed') {
    await resumeAudioContext();
    activeGraph.setSemitones(pitchSemitones);
    return;
  }

  const captureStream = (video as HTMLVideoElement & { captureStream?: () => MediaStream })
    .captureStream;
  if (!captureStream) {
    throw new Error('Cannot capture audio from this video in this browser.');
  }

  teardownAnalysisTap();
  const context = await ensureSharedAudioContext();
  analysisStream = captureStream.call(video);
  const streamSource = context.createMediaStreamSource(analysisStream);
  mediaSource = streamSource;
  boundVideo = video;
  analysisVideo = video;

  const { createPitchGraph } = await import('../shared/pitch-graph');
  activeGraph = await createPitchGraph(streamSource, context, {
    semitones: pitchSemitones,
  });
  state.audioMode = 'direct';
}

async function ensureAudioGraph(video: HTMLVideoElement, pitchSemitones: number): Promise<void> {
  assertAudioAllowed(video);
  if (boundVideo === video && activeGraph && audioContext && audioContext.state !== 'closed') {
    await resumeAudioContext();
    activeGraph.setSemitones(pitchSemitones);
    if (keyDetectionEnabled) {
      startKeyAnalyzer();
    }
    return;
  }

  if (directHookBlocked.has(video)) {
    await ensureCaptureStreamGraph(video, pitchSemitones);
    if (keyDetectionEnabled) {
      startKeyAnalyzer();
    }
    return;
  }

  teardownAnalysisTap();

  if (boundVideo && boundVideo !== video) {
    teardownAudioGraph();
  }

  if (
    boundVideo === video &&
    isMediaElementSource(mediaSource) &&
    audioContext &&
    audioContext.state !== 'closed'
  ) {
    const { createPitchGraph } = await import('../shared/pitch-graph');
    activeGraph = await createPitchGraph(mediaSource, audioContext, {
      semitones: pitchSemitones,
    });
    if (keyDetectionEnabled) {
      startKeyAnalyzer();
    }
    return;
  }

  const context = await ensureSharedAudioContext();

  try {
    mediaSource = context.createMediaElementSource(video);
    boundVideo = video;
  } catch (error) {
    directHookBlocked.add(video);
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[music-scale-changer] direct video hook unavailable, using captureStream:', message);
    await ensureCaptureStreamGraph(video, pitchSemitones);
    if (keyDetectionEnabled) {
      startKeyAnalyzer();
    }
    return;
  }

  const { createPitchGraph } = await import('../shared/pitch-graph');
  activeGraph = await createPitchGraph(mediaSource, context, {
    semitones: pitchSemitones,
  });

  if (keyDetectionEnabled) {
    startKeyAnalyzer();
  }
}

async function ensureExportAudioGraph(video: HTMLVideoElement, pitchSemitones: number): Promise<void> {
  if (boundVideo === video && activeGraph && audioContext && audioContext.state !== 'closed') {
    await resumeAudioContext();
    activeGraph.setSemitones(pitchSemitones);
    return;
  }

  try {
    await ensureAudioGraph(video, pitchSemitones);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[music-scale-changer] export audio graph failed, trying captureStream:', message);
    await ensureCaptureStreamGraph(video, pitchSemitones);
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
  if (isExportActive()) {
    return;
  }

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
  if (isExportActive()) {
    return { ok: true, message: 'Export in progress.' };
  }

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
    releasePitchGraph();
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
    if (isExportActive()) {
      return;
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
  const pick = (): HTMLVideoElement | null =>
    root === document.body ? getVideoElement() : root.querySelector('video');
  playerObserver = new MutationObserver(() => {
    const video = pick();
    if (video) {
      bindVideo(video);
    }
  });
  playerObserver.observe(root, { childList: true, subtree: true });

  const video = pick();
  if (video) {
    bindVideo(video);
  } else {
    updateConnection('idle');
  }
}

function watchForVideo(): void {
  // YouTube: its player root. Any other page: the whole page, so videos added later are found.
  watchPlayerRoot(document.querySelector('#movie_player') ?? document.body);
  document.addEventListener('yt-navigate-finish', onNavigateFinish);
  if (!IS_YOUTUBE) {
    document.addEventListener('play', onAnyVideoPlay, true);
  }
}

/** Web pages: a different video on the page that starts playing becomes the one we control. */
function onAnyVideoPlay(event: Event): void {
  if (event.target instanceof HTMLVideoElement && event.target !== observedVideo && !isExportActive()) {
    bindVideo(event.target);
  }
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
  if (isExportActive()) {
    return;
  }

  keyDetectionEnabled = false;
  stopKeyAnalyzer();

  if (releaseUi && currentPitchSemitones() === 0) {
    stopVideoWatcher();
    document.removeEventListener('yt-navigate-finish', onNavigateFinish);
    document.removeEventListener('play', onAnyVideoPlay, true);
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
  if (isExportActive()) {
    return;
  }

  keyDetectionEnabled = false;
  stopKeyAnalyzer();

  if (currentPitchSemitones() === 0) {
    if (activeGraph) {
      releasePitchGraph();
    } else {
      teardownAnalysisTap();
      if (audioContext && audioContext.state !== 'closed' && !mediaSource) {
        void audioContext.close();
        audioContext = null;
      }
    }
    updateConnection(activated ? 'needs_playback' : 'idle');
  }
}

let exportVideo: HTMLVideoElement | null = null;
let exportFormat: ExportFormat = 'mp3';
let videoRecording: VideoRecording | null = null;
let exportEndedHandler: (() => void) | null = null;
let exportPauseHandler: (() => void) | null = null;
let exportUserSeekHandler: (() => void) | null = null;
let ignoreExportSeekUntil = 0;

function clearExportListeners(): void {
  if (!exportVideo) {
    return;
  }
  if (exportEndedHandler) {
    exportVideo.removeEventListener('ended', exportEndedHandler);
    exportEndedHandler = null;
  }
  if (exportPauseHandler) {
    exportVideo.removeEventListener('pause', exportPauseHandler);
    exportPauseHandler = null;
  }
  if (exportUserSeekHandler) {
    exportVideo.removeEventListener('seeked', exportUserSeekHandler);
    exportUserSeekHandler = null;
  }
}

function seekVideoToStart(video: HTMLVideoElement): Promise<void> {
  ignoreExportSeekUntil = Date.now() + 1500;
  if (video.currentTime < 0.25) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      ignoreExportSeekUntil = Date.now() + 1500;
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = 0;
  });
}

function reportExportFailure(message: string): { ok: false; message: string } {
  console.error('[music-scale-changer] export failed:', message);
  exportRecording = {
    status: 'error',
    elapsedSec: 0,
    totalSec: 0,
    message,
  };
  syncExportOverlay();
  return { ok: false, message };
}

function waitForVideoDuration(video: HTMLVideoElement, timeoutMs = 8000): Promise<number | null> {
  if (Number.isFinite(video.duration) && video.duration > 0) {
    return Promise.resolve(video.duration);
  }

  return new Promise((resolve) => {
    const finish = (duration: number | null) => {
      video.removeEventListener('loadedmetadata', onMetadata);
      video.removeEventListener('durationchange', onMetadata);
      window.clearTimeout(timer);
      resolve(duration);
    };

    const onMetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish(video.duration);
      }
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    video.addEventListener('loadedmetadata', onMetadata);
    video.addEventListener('durationchange', onMetadata);
    onMetadata();
  });
}

function clearExportCapture(): void {
  clearEncodingTimeout();

  if (exportProgressTimer !== null) {
    window.clearInterval(exportProgressTimer);
    exportProgressTimer = null;
  }

  pcmCapture?.stop();
  pcmCapture = null;

  videoRecording?.discard();
  videoRecording = null;

  clearExportListeners();

  try {
    exportPort?.disconnect();
  } catch {
    // ignore
  }
  exportPort = null;
}

async function startAudioExport(
  kbps = DEFAULT_MP3_KBPS,
  format: ExportFormat = 'mp3',
): Promise<{ ok: boolean; message: string }> {
  await traceExport('page:startAudioExport', format);
  if (exportRecording.status === 'recording' || exportRecording.status === 'encoding') {
    return { ok: false, message: 'Export already in progress.' };
  }

  exportRecording = {
    status: 'recording',
    elapsedSec: 0,
    totalSec: 0,
    message: 'Starting export…',
  };
  syncExportOverlay();

  await activate();

  const video = getVideoElement();
  if (!video) {
    return reportExportFailure('No video found on this page.');
  }

  const duration = await waitForVideoDuration(video);
  if (!duration || duration <= 0) {
    return reportExportFailure('Video length not loaded yet — press Play once, then try again.');
  }

  if (duration > MAX_EXPORT_SECONDS) {
    return reportExportFailure(
      `Videos longer than ${MAX_EXPORT_SECONDS / 60} minutes are not supported yet.`,
    );
  }

  await traceExport('page:duration-ok', `${duration}s`);

  exportRecording.totalSec = duration;
  exportRecording.message = 'Preparing full-track export…';
  syncExportOverlay();

  try {
    await ensureExportAudioGraph(video, currentPitchSemitones());
    await traceExport('page:audio-graph-ready');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return reportExportFailure(`Pitch processing unavailable: ${message}`);
  }

  state.pitchActive = currentPitchSemitones() !== 0;
  state.audioMode = 'direct';
  updateConnection('connected_direct');

  if (!activeGraph || !audioContext) {
    return reportExportFailure('Pitch processing unavailable.');
  }

  const meta = getVideoMetadata();
  exportFormat = format;

  if (format === 'mp4') {
    return startVideoExport(video, meta?.title ?? 'youtube-video');
  }

  const filename = buildExportFilename(
    meta?.title ?? 'youtube-audio',
    state.semitones,
    state.fineTuneCents,
    'mp3',
  );

  await chrome.runtime.sendMessage({ type: 'OPEN_OFFSCREEN' } satisfies Message);
  await traceExport('page:offscreen-open-requested');

  let encodeBegin: { ok?: boolean; message?: string } | undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    encodeBegin = (await chrome.runtime.sendMessage({
      type: 'EXPORT_ENCODE_BEGIN',
      payload: {
        sampleRate: audioContext.sampleRate,
        kbps,
        filename,
      },
    } satisfies Message)) as { ok?: boolean; message?: string } | undefined;
    if (encodeBegin?.ok) {
      break;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 150));
  }

  if (!encodeBegin?.ok) {
    await traceExport('page:encode-begin-failed', encodeBegin?.message ?? 'unknown');
    return reportExportFailure(encodeBegin?.message ?? 'MP3 encoder failed to start.');
  }

  await traceExport('page:encode-begin-ok');
  console.info('[music-scale-changer] MP3 encoder ready, starting capture');

  exportPort = chrome.runtime.connect({ name: 'mp3-export' });

  const started = await beginPlaythrough(video, 'Exporting pitch-shifted audio…');
  if (!started.ok) {
    return started;
  }

  pcmCapture = new PcmCapture();
  pcmCapture.start(audioContext, activeGraph.output, (samples) => {
    if (exportRecording.status !== 'recording') {
      return;
    }
    try {
      exportPort?.postMessage({ type: 'pcm', data: float32ToBase64(samples) });
    } catch {
      // Port may have closed.
    }
  });

  startExportProgressTimer();

  return {
    ok: true,
    message: 'Exporting full track from the beginning — keep this tab open.',
  };
}

/** Records the video picture + pitch-shifted audio while the video plays once, in real time. */
async function startVideoExport(
  video: HTMLVideoElement,
  title: string,
): Promise<{ ok: boolean; message: string }> {
  if (!activeGraph || !audioContext) {
    return reportExportFailure('Pitch processing unavailable.');
  }

  let recording: VideoRecording;
  try {
    recording = new VideoRecording(video, audioContext, activeGraph.output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return reportExportFailure(message);
  }

  const filename = buildExportFilename(title, state.semitones, state.fineTuneCents, recording.extension);
  await traceExport('page:video-recorder', recording.mimeType);

  const started = await beginPlaythrough(video, 'Recording video with new audio…');
  if (!started.ok) {
    recording.discard();
    return started;
  }

  videoRecording = recording;
  recording.start();
  recording.onFinished = (blob) => {
    saveBlobToDownloads(blob, filename);
    void traceExport('page:video-saved', `${filename} ${blob.size} bytes`);
    handleExportResult({ ok: true, message: `Saved ${filename} to your Downloads folder.`, filename });
  };

  startExportProgressTimer();

  return {
    ok: true,
    message: 'Recording the video from the beginning — keep this tab open and visible.',
  };
}

function saveBlobToDownloads(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Playback that hasn't moved for this long during a download is treated as stuck. */
const EXPORT_STALL_LIMIT_MS = 30_000;

function startExportProgressTimer(): void {
  let lastTime = -1;
  let lastProgressAt = Date.now();
  exportProgressTimer = window.setInterval(() => {
    if (!exportVideo || exportRecording.status !== 'recording') {
      return;
    }

    // YouTube sometimes swaps in a new <video> element (player reload, ads, recovery
    // after buffering). The recording is tied to the old one, so stop with a clear message.
    if (!exportVideo.isConnected || getVideoElement() !== exportVideo) {
      void cancelAudioExport('YouTube reloaded its player during the download — please try again.');
      return;
    }

    if (exportVideo.currentTime !== lastTime) {
      lastTime = exportVideo.currentTime;
      lastProgressAt = Date.now();
    } else if (Date.now() - lastProgressAt > EXPORT_STALL_LIMIT_MS) {
      void cancelAudioExport('The video stopped playing (buffering?) — please try again.');
      return;
    }

    exportRecording.elapsedSec = exportVideo.currentTime;
    syncExportOverlay();
    if (exportRecording.elapsedSec >= MAX_EXPORT_SECONDS) {
      void stopAudioExport();
    }
  }, 500);
}

/** Restart the video from 0, wire end/pause/seek handlers, and start playback. */
async function beginPlaythrough(
  video: HTMLVideoElement,
  recordingMessage: string,
): Promise<{ ok: boolean; message: string }> {
  exportVideo = video;
  exportRecording.message = 'Restarting from the beginning…';
  syncExportOverlay();

  await seekVideoToStart(video);

  exportEndedHandler = () => {
    void stopAudioExport();
  };
  video.addEventListener('ended', exportEndedHandler);

  exportPauseHandler = () => {
    if (exportRecording.status !== 'recording' || !video.paused) {
      return;
    }
    // At the natural end the browser fires "pause" just before "ended". Finish here, before the
    // page's own "ended" handler can load the next video (autoplay, playlists).
    if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration - 0.25)) {
      void stopAudioExport();
      return;
    }
    void video.play().catch(() => {
      void cancelAudioExport('Export stopped — video was paused.');
    });
  };
  video.addEventListener('pause', exportPauseHandler);

  exportUserSeekHandler = () => {
    if (exportRecording.status !== 'recording' || Date.now() < ignoreExportSeekUntil) {
      return;
    }
    void cancelAudioExport('Export stopped — video was seeked.');
  };
  video.addEventListener('seeked', exportUserSeekHandler);

  exportRecording.message = recordingMessage;
  syncExportOverlay();

  try {
    await video.play();
  } catch {
    await cancelAudioExport('Could not start playback for export.');
    return reportExportFailure('Could not start playback for export.');
  }

  return { ok: true, message: recordingMessage };
}

async function stopAudioExport(): Promise<{ ok: boolean; message: string }> {
  if (exportRecording.status !== 'recording') {
    return { ok: false, message: 'No recording in progress.' };
  }

  exportRecording.status = 'encoding';
  exportRecording.message = exportFormat === 'mp4' ? 'Saving video…' : 'Encoding MP3…';
  syncExportOverlay();
  startEncodingTimeout();

  if (exportProgressTimer !== null) {
    window.clearInterval(exportProgressTimer);
    exportProgressTimer = null;
  }

  if (exportFormat === 'mp4') {
    clearExportListeners();
    exportVideo = null;
    const recording = videoRecording;
    videoRecording = null;
    recording?.stop();
    return { ok: true, message: 'Saving video…' };
  }

  pcmCapture?.stop();
  pcmCapture = null;

  clearExportListeners();

  exportPort?.postMessage({ type: 'end' });
  const port = exportPort;
  exportPort = null;
  exportVideo = null;
  window.setTimeout(() => {
    try {
      port?.disconnect();
    } catch {
      // ignore
    }
  }, 300);

  return { ok: true, message: 'Encoding MP3…' };
}

async function cancelAudioExport(reason?: string): Promise<{ ok: boolean; message: string }> {
  clearExportCapture();
  exportRecording = {
    status: 'error',
    elapsedSec: 0,
    totalSec: 0,
    message: reason ?? 'Export cancelled.',
  };
  exportVideo = null;
  syncExportOverlay();
  return { ok: true, message: exportRecording.message ?? 'Export cancelled.' };
}

function handleExportResult(payload: { ok: boolean; message: string; filename?: string }): void {
  clearEncodingTimeout();
  exportRecording = {
    status: payload.ok ? 'done' : 'error',
    elapsedSec: exportRecording.elapsedSec,
    totalSec: exportRecording.totalSec,
    message: payload.message,
  };
  exportVideo = null;
  syncExportOverlay();
}

chrome.runtime.onMessage.addListener((message: Message) => {
  if (message.type === 'EXPORT_RESULT') {
    handleExportResult(message.payload);
  }
});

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
    if (!isExportActive()) {
      deactivate(message.payload.releaseUi ?? true);
    }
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

  if (message.type === 'START_AUDIO_EXPORT') {
    void (async () => {
      const { traceExport } = await import('../shared/export-trace');
      await traceExport('page:received-start');
      try {
        const payload = await startAudioExport(message.payload.kbps, message.payload.format);
        await traceExport('page:start-result', payload.ok ? 'ok' : payload.message);
        sendResponse({ type: 'EXPORT_RESULT', payload });
      } catch (error: unknown) {
        const text = error instanceof Error ? error.message : String(error);
        await traceExport('page:start-threw', text);
        sendResponse({ type: 'EXPORT_RESULT', payload: { ok: false, message: text } });
      }
    })();
    return true;
  }

  if (message.type === 'STOP_AUDIO_EXPORT') {
    void stopAudioExport().then((payload) => {
      sendResponse({ type: 'EXPORT_RESULT', payload });
    });
    return true;
  }

  if (message.type === 'CANCEL_AUDIO_EXPORT') {
    void cancelAudioExport(message.payload.reason).then((payload) => {
      sendResponse({ type: 'EXPORT_RESULT', payload });
    });
    return true;
  }

  return false;
}
