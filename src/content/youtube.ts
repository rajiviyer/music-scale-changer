import type { ConnectionState, Message, PlayerStatePayload, VideoMetadata } from '../shared/messages';
import {
  clampFineTuneCents,
  clampSemitones,
  effectivePitchSemitones,
  loadGlobalSettings,
  loadVideoSettings,
  saveVideoSettings,
  type GlobalSettings,
} from '../shared/storage';

declare global {
  interface Window {
    __mscContentScriptLoaded?: boolean;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'PING') {
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

if (!window.__mscContentScriptLoaded) {
  window.__mscContentScriptLoaded = true;
  bootContentScript();
}

function bootContentScript(): void {
  const state = {
    connection: 'idle' as ConnectionState,
    semitones: 0,
    fineTuneCents: 0,
    pitchActive: false,
    audioMode: 'none' as PlayerStatePayload['audioMode'],
    statusMessage: undefined as string | undefined,
    currentVideoId: '',
  };

  let globalSettings: GlobalSettings | null = null;
  let activeGraph: { dispose: () => void; setSemitones: (n: number) => void } | null = null;
  let audioContext: AudioContext | null = null;
  let mediaSource: MediaElementAudioSourceNode | null = null;
  let boundVideo: HTMLVideoElement | null = null;
  let observedVideo: HTMLVideoElement | null = null;
  let pitchApplyQueue: Promise<{ ok: boolean; message: string }> = Promise.resolve({
    ok: true,
    message: '',
  });

  void loadGlobalSettings().then((settings) => {
    globalSettings = settings;
  });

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

  function currentPitchSemitones(): number {
    return effectivePitchSemitones({
      semitones: state.semitones,
      fineTuneCents: state.fineTuneCents,
    });
  }

  function buildStatePayload(): PlayerStatePayload {
    return {
      connection: state.connection,
      video: getVideoMetadata(),
      semitones: state.semitones,
      fineTuneCents: state.fineTuneCents,
      pitchActive: state.pitchActive,
      audioMode: state.audioMode,
      statusMessage: state.statusMessage,
    };
  }

  function updateConnection(next: ConnectionState, message?: string): void {
    state.connection = next;
    state.statusMessage = message;
  }

  /** Full teardown — only when YouTube replaces the video element (navigation). */
  function teardownAudioGraph(): void {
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
    if (!globalSettings) {
      globalSettings = await loadGlobalSettings();
    }
    const meta = getVideoMetadata();
    if (!meta?.videoId) {
      return;
    }
    await saveVideoSettings(
      meta.videoId,
      { semitones: state.semitones, fineTuneCents: state.fineTuneCents },
      globalSettings,
    );
  }

  async function loadPitchForCurrentVideo(): Promise<void> {
    if (!globalSettings) {
      globalSettings = await loadGlobalSettings();
    }
    const meta = getVideoMetadata();
    const videoId = meta?.videoId ?? '';

    if (videoId === state.currentVideoId) {
      return;
    }

    if (!videoId) {
      state.semitones = 0;
      state.fineTuneCents = 0;
      return;
    }

    state.currentVideoId = videoId;
    const stored = await loadVideoSettings(videoId, globalSettings);
    state.semitones = stored.semitones;
    state.fineTuneCents = stored.fineTuneCents;
  }

  async function ensureAudioGraph(video: HTMLVideoElement, pitchSemitones: number): Promise<void> {
    if (boundVideo === video && activeGraph && audioContext && audioContext.state !== 'closed') {
      activeGraph.setSemitones(pitchSemitones);
      return;
    }

    if (boundVideo && boundVideo !== video) {
      teardownAudioGraph();
    }

    audioContext = new AudioContext();
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    mediaSource = audioContext.createMediaElementSource(video);
    boundVideo = video;

    const { createPitchGraph } = await import('../shared/pitch-graph');
    activeGraph = await createPitchGraph(mediaSource, audioContext, {
      semitones: pitchSemitones,
    });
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

    const pitchSemitones = currentPitchSemitones();

    try {
      if (boundVideo && boundVideo !== video) {
        teardownAudioGraph();
      }

      if (pitchSemitones === 0 && !activeGraph) {
        state.pitchActive = false;
        state.audioMode = 'none';
        updateConnection('needs_playback');
        await persistPitch();
        return { ok: true, message: 'Original pitch.' };
      }

      await ensureAudioGraph(video, pitchSemitones);
      state.pitchActive = true;
      state.audioMode = 'direct';
      updateConnection('connected_direct');
      await persistPitch();
      return {
        ok: true,
        message: pitchSemitones === 0 ? 'Original pitch restored.' : 'Pitch updated.',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (activeGraph && boundVideo === video) {
        try {
          activeGraph.setSemitones(pitchSemitones);
          state.pitchActive = true;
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
    if (!globalSettings) {
      globalSettings = await loadGlobalSettings();
    }

    state.semitones = clampSemitones(semitones, globalSettings);
    if (fineTuneCents !== undefined) {
      state.fineTuneCents = clampFineTuneCents(fineTuneCents);
    }

    return applyPitch();
  }

  async function resetPitch(): Promise<{ ok: boolean; message: string }> {
    state.semitones = 0;
    state.fineTuneCents = 0;
    setPageMuted(false);

    const result = await applyPitch();
    if (result.ok) {
      updateConnection(activeGraph ? 'connected_direct' : 'needs_playback');
    }
    return { ok: true, message: 'Reset to original pitch.' };
  }

  function bindVideoEvents(video: HTMLVideoElement): void {
    video.addEventListener('play', () => {
      void (async () => {
        await loadPitchForCurrentVideo();
        if (currentPitchSemitones() !== 0) {
          await applyPitch();
        } else if (!state.pitchActive) {
          updateConnection('needs_playback');
        }
      })();
    });

    video.addEventListener('seeked', () => {
      if (activeGraph) {
        activeGraph.setSemitones(currentPitchSemitones());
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
      }
    });
  }

  function watchForVideo(): void {
    const attach = () => {
      const video = getVideoElement();
      if (!video) {
        updateConnection('idle');
        return;
      }
      bindVideo(video);
    };

    attach();
    const observer = new MutationObserver(attach);
    observer.observe(document.documentElement, { childList: true, subtree: true });

    document.addEventListener('yt-navigate-finish', () => {
      teardownAudioGraph();
      observedVideo = null;
      state.currentVideoId = '';
      setPageMuted(false);
      void loadPitchForCurrentVideo().then(attach);
    });
  }

  watchForVideo();

  chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
    if (message.type === 'GET_STATE') {
      sendResponse({ type: 'STATE', payload: buildStatePayload() });
      return false;
    }

    if (message.type === 'SET_PITCH') {
      void setPitch(message.payload.semitones, message.payload.fineTuneCents).then((payload) => {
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

    if (message.type === 'MUTE_PAGE_AUDIO') {
      setPageMuted(message.payload.muted);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'SET_SEMITONES') {
      void setPitch(message.payload.semitones).then((payload) => {
        sendResponse({ type: 'PITCH_RESULT', payload });
      });
      return true;
    }

    return false;
  });

  console.info('[music-scale-changer] content script ready');
}
