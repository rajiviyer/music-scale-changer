/**
 * Taps an audio node and delivers PCM chunks while export is active.
 * Uses ScriptProcessorNode (export-only; not used during normal playback).
 */
export class PcmCapture {
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;

  start(
    audioContext: AudioContext,
    source: AudioNode,
    onChunk: (samples: Float32Array) => void,
  ): void {
    this.stop();

    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const silentGain = audioContext.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      onChunk(new Float32Array(input));
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(audioContext.destination);

    this.processor = processor;
    this.silentGain = silentGain;
  }

  stop(): void {
    try {
      this.processor?.disconnect();
      this.silentGain?.disconnect();
    } catch {
      // ignore
    }
    this.processor = null;
    this.silentGain = null;
  }
}
