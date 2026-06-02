import { createPitchGraph, summarizeSpike } from '../shared/pitch-graph';
import type { Message } from '../shared/messages';

let audioContext: AudioContext | null = null;
let activeDispose: (() => void) | null = null;

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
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
          // Chrome-specific tab capture constraints for offscreen processing.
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

console.info('[music-scale-changer] offscreen document ready');
