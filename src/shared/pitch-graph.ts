import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
import type { SpikeResult } from './messages';

export interface PitchGraphOptions {
  semitones?: number;
  onLatency?: (ms: number) => void;
}

let registeredContext: AudioContext | null = null;

async function ensureRegistered(context: AudioContext): Promise<void> {
  if (registeredContext === context) {
    return;
  }
  await SoundTouchNode.register(context, processorUrl);
  registeredContext = context;
}

/**
 * Builds a Web Audio graph with SoundTouch worklet-based pitch shifting.
 */
export async function createPitchGraph(
  input: MediaElementAudioSourceNode | MediaStreamAudioSourceNode,
  audioContext: AudioContext,
  options: PitchGraphOptions = {},
): Promise<{
  output: SoundTouchNode;
  setSemitones: (semitones: number) => void;
  dispose: () => void;
}> {
  const startedAt = performance.now();
  await ensureRegistered(audioContext);

  const shifter = new SoundTouchNode({ context: audioContext });
  const semitones = options.semitones ?? 0;
  shifter.pitchSemitones.value = semitones;

  input.connect(shifter);
  shifter.connect(audioContext.destination);

  options.onLatency?.(performance.now() - startedAt);

  return {
    output: shifter,
    setSemitones(next) {
      shifter.pitchSemitones.value = next;
    },
    dispose() {
      try {
        shifter.disconnect();
        input.disconnect();
      } catch {
        // ignore double-dispose
      }
    },
  };
}

export function summarizeSpike(
  method: SpikeResult['method'],
  ok: boolean,
  message: string,
  latencyMs?: number,
): SpikeResult {
  return { ok, method, message, latencyMs };
}
