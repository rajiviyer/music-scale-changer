import { createMp3Encoder, ensureLamejsReady, type LameMp3Encoder } from './lamejs-global';
import { float32ToInt16 } from './export-utils';

export { ensureLamejsReady };

export class StreamingMp3Encoder {
  private readonly encoder: LameMp3Encoder;
  private readonly parts: Uint8Array[] = [];

  constructor(sampleRate: number, kbps: number) {
    this.encoder = createMp3Encoder(1, sampleRate, kbps);
  }

  write(samples: Float32Array): void {
    const int16 = float32ToInt16(samples);
    const mp3buf = this.encoder.encodeBuffer(int16);
    if (mp3buf.length > 0) {
      this.parts.push(new Uint8Array(mp3buf));
    }
  }

  finish(): Uint8Array {
    const flush = this.encoder.flush();
    if (flush.length > 0) {
      this.parts.push(new Uint8Array(flush));
    }

    const total = this.parts.reduce((sum, part) => sum + part.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of this.parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    return merged;
  }
}
