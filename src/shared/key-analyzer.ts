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
/** A new key must fit better than the current answer by this much (correlation) to replace it. */
const SWITCH_MARGIN = 0.02;
const ANALYSIS_INTERVAL_MS = 2500;
/** About 8 s of audio before the first answer; two or three chords are not enough to tell. */
const MIN_BUFFERS = 20;
/** Share of accumulated chroma kept at each analysis: about 17 s of memory. */
const CHROMA_DECAY = 0.85;
const BUFFER_SIZE = 8192;
const SAMPLE_INTERVAL_MS = 400;

export class KeyAnalyzer {
  private analyser: AnalyserNode | null = null;
  private source: AudioNode | null = null;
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
    // Already listening to this audio: keep what has been heard so far (and the detected key).
    if (this.active && this.source === source) {
      return;
    }
    // Restarting on a new audio node of the same song (e.g. after a pitch change rebuilds the
    // graph) keeps the key heard so far; clearDetection() starts over for a different song.
    this.stop();
    this.source = source;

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
    this.source = null;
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

  /** Forget what was heard (a different song is playing); keeps listening if running. */
  clearDetection(): void {
    this.chromaSum.fill(0);
    this.chromaCount = 0;
    this.lastAnalysisAt = 0;
    this.stableKey = null;
    this.stableConfidence = 0;
    this.manualKey = undefined;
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

    this.chromaSum = this.chromaSum.map((value) => value * CHROMA_DECAY);
    this.chromaCount = Math.max(1, Math.floor(this.chromaCount * CHROMA_DECAY));
  }

  private applyEstimate(estimate: KeyEstimate): void {
    const { key, confidence, correlations } = estimate;
    if (!this.stableKey || key === this.stableKey) {
      this.stableKey = key;
      this.stableConfidence = confidence;
      return;
    }
    // Keep the current answer unless the new key now clearly fits better (avoids flicker),
    // comparing how well each fits the music heard so far, not an old confidence value.
    const stableScore = correlations.find((entry) => entry.key === this.stableKey)?.score;
    const topScore = correlations[0]?.score ?? 0;
    if (stableScore === undefined || topScore - stableScore > SWITCH_MARGIN) {
      this.stableKey = key;
      this.stableConfidence = confidence;
    } else {
      // Contested: keep the key but report it as uncertain.
      this.stableConfidence = 0;
    }
  }
}
