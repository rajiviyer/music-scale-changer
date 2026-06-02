import Meyda from 'meyda/dist/esm/main.js';
import {
  estimateKeyFromChroma,
  type KeyEstimate,
  type KeyName,
  semitonesBetweenKeys,
} from './key-detection';

export type KeyDetectionStatus = 'idle' | 'analyzing' | 'ready' | 'low_confidence';

export interface KeyDetectionState {
  status: KeyDetectionStatus;
  detectedKey?: KeyName;
  confidence: number;
  targetKey?: KeyName;
  manualKey?: KeyName;
}

const LOW_CONFIDENCE = 0.12;
const HYSTERESIS = 0.04;
const ANALYSIS_INTERVAL_MS = 2500;
const MIN_BUFFERS = 6;
const BUFFER_SIZE = 8192;
const SAMPLE_INTERVAL_MS = 400;

export class KeyAnalyzer {
  private analyser: AnalyserNode | null = null;
  private timeDomainBuffer: Float32Array<ArrayBuffer> | null = null;
  private sampleTimer: number | null = null;
  private active = false;
  private chromaSum = new Array<number>(12).fill(0);
  private chromaCount = 0;
  private lastAnalysisAt = 0;
  private stableKey: KeyName | null = null;
  private stableConfidence = 0;
  private targetKey?: KeyName;
  private manualKey?: KeyName;

  start(audioContext: AudioContext, source: AudioNode): void {
    this.stop();
    this.chromaSum.fill(0);
    this.chromaCount = 0;
    this.lastAnalysisAt = 0;
    this.stableKey = null;
    this.stableConfidence = 0;

    Meyda.bufferSize = BUFFER_SIZE;
    Meyda.sampleRate = audioContext.sampleRate;
    Meyda.audioContext = audioContext;

    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = BUFFER_SIZE;
    this.timeDomainBuffer = new Float32Array(BUFFER_SIZE);
    source.connect(this.analyser);
    this.active = true;

    this.sampleTimer = window.setInterval(() => {
      this.sampleChroma();
    }, SAMPLE_INTERVAL_MS);
  }

  stop(): void {
    if (this.sampleTimer !== null) {
      window.clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }

    try {
      this.analyser?.disconnect();
    } catch {
      // ignore double-disconnect
    }

    this.analyser = null;
    this.timeDomainBuffer = null;
    this.active = false;
  }

  reset(): void {
    this.stop();
    this.chromaSum.fill(0);
    this.chromaCount = 0;
    this.stableKey = null;
    this.stableConfidence = 0;
    this.manualKey = undefined;
    this.targetKey = undefined;
  }

  setTargetKey(key: KeyName | undefined): void {
    this.targetKey = key;
  }

  setManualKey(key: KeyName | undefined): void {
    this.manualKey = key;
  }

  getActiveKey(): KeyName | undefined {
    return this.manualKey ?? this.stableKey ?? undefined;
  }

  semitonesToTarget(): number | null {
    if (!this.targetKey) {
      return null;
    }
    const from = this.getActiveKey();
    if (!from) {
      return null;
    }
    return semitonesBetweenKeys(from, this.targetKey);
  }

  getState(): KeyDetectionState {
    if (!this.active) {
      return {
        status: 'idle',
        confidence: 0,
        targetKey: this.targetKey,
        manualKey: this.manualKey,
      };
    }

    if (!this.stableKey) {
      return {
        status: 'analyzing',
        confidence: 0,
        targetKey: this.targetKey,
        manualKey: this.manualKey,
      };
    }

    const status: KeyDetectionStatus =
      this.stableConfidence < LOW_CONFIDENCE ? 'low_confidence' : 'ready';

    return {
      status,
      detectedKey: this.stableKey,
      confidence: Math.round(this.stableConfidence * 100),
      targetKey: this.targetKey,
      manualKey: this.manualKey,
    };
  }

  private sampleChroma(): void {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) {
      return;
    }

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    const chroma = Meyda.extract('chroma', Array.from(this.timeDomainBuffer)) as
      | number[]
      | undefined;
    if (!chroma || chroma.length !== 12) {
      return;
    }
    this.pushChroma(chroma);
  }

  private pushChroma(chroma: number[]): void {
    for (let i = 0; i < 12; i += 1) {
      this.chromaSum[i] += chroma[i] ?? 0;
    }
    this.chromaCount += 1;

    const now = performance.now();
    if (now - this.lastAnalysisAt < ANALYSIS_INTERVAL_MS || this.chromaCount < MIN_BUFFERS) {
      return;
    }

    this.lastAnalysisAt = now;
    const average = this.chromaSum.map((value) => value / this.chromaCount);
    this.applyEstimate(estimateKeyFromChroma(average));

    this.chromaSum = this.chromaSum.map((value) => value * 0.6);
    this.chromaCount = Math.max(1, Math.floor(this.chromaCount * 0.6));
  }

  private applyEstimate(estimate: KeyEstimate): void {
    const { key, confidence } = estimate;
    if (
      !this.stableKey ||
      key === this.stableKey ||
      confidence > this.stableConfidence + HYSTERESIS
    ) {
      this.stableKey = key;
      this.stableConfidence = confidence;
    }
  }
}
