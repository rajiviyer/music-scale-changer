import type { ConnectionState, Message, SpikeResult, VideoMetadata } from '../shared/messages';

const state: {
  connection: ConnectionState;
  video?: VideoMetadata;
  lastSpike?: SpikeResult;
} = {
  connection: 'idle',
};

function getVideoElement(): HTMLVideoElement | null {
  return document.querySelector('video.html5-main-video, video');
}

function getVideoMetadata(): VideoMetadata | undefined {
  const video = getVideoElement();
  if (!video) {
    return undefined;
  }

  const videoId = new URLSearchParams(location.search).get('v') ?? location.pathname.split('/').pop() ?? '';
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
  void chrome.runtime.sendMessage({
    type: 'STATE',
    payload: {
      connection: state.connection,
      video: getVideoMetadata(),
      spike: state.lastSpike,
    },
  } satisfies Message);
}

let activeGraph: { dispose: () => void; setSemitones: (n: number) => void } | null = null;
let audioContext: AudioContext | null = null;
let mediaSource: MediaElementAudioSourceNode | null = null;

async function runMediaElementSpike(semitones: number): Promise<SpikeResult> {
  const video = getVideoElement();
  if (!video) {
    const result = {
      ok: false,
      method: 'media_element' as const,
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
      message: 'Press Play on the video, then retry the spike.',
    };
  }

  try {
    audioContext ??= new AudioContext();
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    if (!mediaSource) {
      mediaSource = audioContext.createMediaElementSource(video);
    }

    activeGraph?.dispose();
    const { createPitchGraph, summarizeSpike } = await import('../shared/pitch-graph');
    let latencyMs = 0;
    activeGraph = await createPitchGraph(mediaSource, audioContext, {
      semitones,
      onLatency(ms) {
        latencyMs = ms;
      },
    });

    const result = summarizeSpike(
      'media_element',
      true,
      `createMediaElementSource() connected; pitch shift ${semitones >= 0 ? '+' : ''}${semitones} st.`,
      latencyMs,
    );
    state.lastSpike = result;
    updateConnection('connected_direct');
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const result = {
      ok: false,
      method: 'media_element' as const,
      message: `Media element hook failed: ${message}`,
    };
    state.lastSpike = result;
    updateConnection('pitch_unavailable');
    return result;
  }
}

function bindNavigation(): void {
  document.addEventListener('yt-navigate-finish', () => {
    activeGraph?.dispose();
    activeGraph = null;
    mediaSource = null;
    audioContext?.close().catch(() => undefined);
    audioContext = null;
    updateConnection(getVideoElement() ? 'needs_playback' : 'idle');
  });
}

function bindPlaybackSignals(): void {
  const video = getVideoElement();
  if (!video) {
    updateConnection('idle');
    return;
  }

  const onPlay = () => {
    if (state.connection === 'needs_playback' || state.connection === 'idle') {
      updateConnection('needs_playback');
    }
  };

  video.addEventListener('play', onPlay);
  updateConnection(video.paused ? 'needs_playback' : 'needs_playback');
}

bindNavigation();
bindPlaybackSignals();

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
    return true;
  }

  if (message.type === 'RUN_MEDIA_SPIKE') {
    void runMediaElementSpike(message.payload.semitones).then((payload) => {
      sendResponse({ type: 'SPIKE_RESULT', payload });
    });
    return true;
  }

  if (message.type === 'SET_SEMITONES' && activeGraph) {
    activeGraph.setSemitones(message.payload.semitones);
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

console.info('[music-scale-changer] Phase 0 content script loaded');
