import type { ConnectionState, Message, SpikeResult, VideoMetadata } from '../shared/messages';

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
const state: {
  connection: ConnectionState;
  video?: VideoMetadata;
  lastSpike?: SpikeResult;
} = {
  connection: 'idle',
};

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

function updateConnection(next: ConnectionState): void {
  state.connection = next;
}

function resetAudioGraph(): void {
  activeGraph?.dispose();
  activeGraph = null;
  mediaSource = null;
  if (audioContext) {
    void audioContext.close();
    audioContext = null;
  }
}

let activeGraph: { dispose: () => void; setSemitones: (n: number) => void } | null = null;
let audioContext: AudioContext | null = null;
let mediaSource: MediaElementAudioSourceNode | null = null;
let boundVideo: HTMLVideoElement | null = null;
let observedVideo: HTMLVideoElement | null = null;

async function ensurePitchGraph(semitones: number): Promise<SpikeResult> {
  const video = getVideoElement();
  if (!video) {
    const result: SpikeResult = {
      ok: false,
      method: 'media_element',
      message: 'No YouTube video element found.',
    };
    state.lastSpike = result;
    updateConnection('error');
    return result;
  }

  if (video.paused) {
    updateConnection('needs_playback');
    return {
      ok: false,
      method: 'media_element',
      message: 'Press Play on the video, then retry.',
    };
  }

  try {
    if (boundVideo && boundVideo !== video) {
      resetAudioGraph();
    }

    if (activeGraph) {
      activeGraph.setSemitones(semitones);
      const result = summarizeSuccess(semitones, 'Updated pitch on existing graph.');
      state.lastSpike = result;
      updateConnection('connected_direct');
      return result;
    }

    audioContext = new AudioContext();
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    mediaSource = audioContext.createMediaElementSource(video);
    boundVideo = video;

    const { createPitchGraph } = await import('../shared/pitch-graph');
    let latencyMs = 0;
    activeGraph = await createPitchGraph(mediaSource, audioContext, {
      semitones,
      onLatency(ms) {
        latencyMs = ms;
      },
    });

    const result = summarizeSuccess(
      semitones,
      `Connected to video element; pitch shift ${formatSemitones(semitones)}.`,
      latencyMs,
    );
    state.lastSpike = result;
    updateConnection('connected_direct');
    return result;
  } catch (error) {
    resetAudioGraph();
    boundVideo = null;
    const message = error instanceof Error ? error.message : String(error);
    const result: SpikeResult = {
      ok: false,
      method: 'media_element',
      message: `Media element hook failed: ${message}`,
    };
    state.lastSpike = result;
    updateConnection('pitch_unavailable');
    return result;
  }
}

function formatSemitones(semitones: number): string {
  return `${semitones >= 0 ? '+' : ''}${semitones} st`;
}

function summarizeSuccess(semitones: number, message: string, latencyMs?: number): SpikeResult {
  return {
    ok: true,
    method: 'media_element',
    message: `${message} (${formatSemitones(semitones)})`,
    latencyMs,
  };
}

function bindVideo(video: HTMLVideoElement): void {
  if (video === observedVideo) {
    return;
  }
  observedVideo = video;

  video.addEventListener('play', () => {
    if (!activeGraph && state.connection !== 'connected_direct') {
      updateConnection('needs_playback');
    }
  });

  updateConnection(activeGraph ? 'connected_direct' : video.paused ? 'needs_playback' : 'needs_playback');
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
    resetAudioGraph();
    boundVideo = null;
    observedVideo = null;
    attach();
  });
}

watchForVideo();

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  if (message.type === 'GET_STATE') {
    sendResponse({
      type: 'STATE',
      payload: {
        connection: state.connection,
        video: getVideoMetadata(),
        spike: state.lastSpike,
      },
    });
    return false;
  }

  if (message.type === 'RUN_MEDIA_SPIKE') {
    void ensurePitchGraph(message.payload.semitones).then((payload) => {
      sendResponse({ type: 'SPIKE_RESULT', payload });
    });
    return true;
  }

  if (message.type === 'SET_SEMITONES' && activeGraph) {
    activeGraph.setSemitones(message.payload.semitones);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

console.info('[music-scale-changer] content script ready');
}
