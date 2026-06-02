import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
import type { SpikeResult } from './messages';

export interface PitchGraphOptions {
  semitones?: number;
  onLatency?: (ms: number) => void;
}

export interface SetPitchOptions {
  /** Skip ramp — use after seek or AudioContext resume. */
  immediate?: boolean;
}

/** Semitone ramp duration for slider changes (reduces clicks/glitches). */
export const PITCH_RAMP_SECONDS = 0.1;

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
  setSemitones: (semitones: number, options?: SetPitchOptions) => void;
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
    setSemitones(next, options) {
      const param = shifter.pitchSemitones;
      const now = audioContext.currentTime;
      param.cancelScheduledValues(now);

      if (options?.immediate) {
        param.setValueAtTime(next, now);
        return;
      }

      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(next, now + PITCH_RAMP_SECONDS);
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
