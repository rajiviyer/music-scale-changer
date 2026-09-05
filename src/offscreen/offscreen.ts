import { StreamingMp3Encoder, ensureLamejsReady } from '../shared/mp3-encode';
import type { Message } from '../shared/messages';
import { createPitchGraph, summarizeSpike } from '../shared/pitch-graph';
import { traceExport } from '../shared/export-trace';

let audioContext: AudioContext | null = null;
let activeDispose: (() => void) | null = null;
let mp3Encoder: StreamingMp3Encoder | null = null;
let exportFilename = 'youtube-audio.mp3';

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'mp3-export') {
    return;
  }

  port.onMessage.addListener((message: { type: string; buffer?: ArrayBuffer; length?: number }) => {
    if (message.type === 'pcm' && message.buffer && mp3Encoder) {
      const samples = new Float32Array(message.buffer, 0, message.length ?? 0);
      mp3Encoder.write(samples);
      return;
    }

    if (message.type === 'end') {
      void finishExport();
    }
  });

  port.onDisconnect.addListener(() => {
    mp3Encoder = null;
  });
});

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  if (message.type === 'EXPORT_ENCODE_BEGIN') {
    void (async () => {
      try {
        await traceExport('offscreen:encode-begin');
        await ensureLamejsReady();
        await traceExport('offscreen:lamejs-ready');
        mp3Encoder = new StreamingMp3Encoder(message.payload.sampleRate, message.payload.kbps);
        exportFilename = message.payload.filename;
        await traceExport('offscreen:encoder-created');
        sendResponse({ ok: true });
      } catch (error) {
        mp3Encoder = null;
        const text = error instanceof Error ? error.message : String(error);
        await traceExport('offscreen:encode-begin-failed', text);
        console.error('[music-scale-changer] MP3 encoder init failed:', text);
        sendResponse({ ok: false, message: text });
      }
    })();
    return true;
  }

  if (message.type === 'EXPORT_ENCODE_END') {
    void finishExport().then((result) => {
      sendResponse(result);
    });
    return true;
  }

  if (message.type !== 'PROCESS_TAB_CAPTURE') {
    return false;
  }

  void (async () => {
    try {
      const { semitones, streamId } = message.payload;

      audioContext ??= new AudioContext();
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }

      activeDispose?.();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
          },
        },
      } as MediaStreamConstraints);

      const source = audioContext.createMediaStreamSource(stream);
      let latencyMs = 0;
      const graph = await createPitchGraph(source, audioContext, {
        semitones,
        onLatency(ms) {
          latencyMs = ms;
        },
      });
      activeDispose = graph.dispose;

      sendResponse({
        type: 'SPIKE_RESULT',
        payload: summarizeSpike(
          'tab_capture',
          true,
          `Tab capture stream processed with pitch shift ${semitones >= 0 ? '+' : ''}${semitones} st.`,
          latencyMs,
        ),
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      sendResponse({
        type: 'SPIKE_RESULT',
        payload: summarizeSpike('tab_capture', false, text),
      });
    }
  })();

  return true;
});

async function finishExport(): Promise<{ ok: boolean; message: string }> {
  if (!mp3Encoder) {
    return { ok: false, message: 'No export in progress.' };
  }

  const data = mp3Encoder.finish();
  mp3Encoder = null;

  if (data.length === 0) {
    return { ok: false, message: 'No audio captured.' };
  }

  const buffer = new Uint8Array(data).buffer;

  await chrome.runtime.sendMessage({
    type: 'EXPORT_ENCODE_COMPLETE',
    payload: {
      buffer,
      filename: exportFilename,
    },
  } satisfies Message);

  return { ok: true, message: 'Encoding complete.' };
}

console.info('[music-scale-changer] offscreen document ready');
void ensureLamejsReady()
  .then(() => {
    console.info('[music-scale-changer] lamejs ready', typeof globalThis.lamejs?.Mp3Encoder);
  })
  .catch((error) => {
    console.error('[music-scale-changer] failed to preload lamejs:', error);
  });
