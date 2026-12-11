/**
 * Phase 0 spike: sanity-check key estimation module loads and runs.
 * Run: pnpm spike:key-detection
 *
 * Accurate key detection on real music is validated in Phase 3 with Meyda + live audio.
 */

import { estimateKeyFromChroma, KEY_NAMES, semitonesBetweenKeys } from '../src/shared/key-detection.js';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function majorChroma(root: number): number[] {
  const chroma = new Array(12).fill(0);
  for (const interval of [0, 2, 4, 5, 7, 9, 11]) {
    chroma[(root + interval) % 12] = 1;
  }
  return chroma;
}

const cMajor = estimateKeyFromChroma(majorChroma(0));
assert(cMajor.key === 'C major', `Expected C major, got ${cMajor.key}`);
assert(cMajor.correlations.length === 5, 'Expected top-5 correlation list');
assert(cMajor.confidence >= 0 && cMajor.confidence <= 1, 'Confidence out of range');

const semitones = semitonesBetweenKeys('C major', 'D major');
assert(semitones === 2, `Expected +2 semitones C→D, got ${semitones}`);

assert(KEY_NAMES.length === 24, 'Expected 24 key labels');

// Every key, not just C: a scale-shaped chroma (tonic strongest, then fifth and third) per key.
for (const [index, name] of KEY_NAMES.entries()) {
  const tonic = index % 12;
  const steps = index < 12 ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
  const weights = [1, 0.5, 0.8, 0.5, 0.9, 0.5, 0.45];
  const chroma = new Array<number>(12).fill(0.05);
  steps.forEach((step, i) => (chroma[(tonic + step) % 12] = weights[i]));
  const detected = estimateKeyFromChroma(chroma).key;
  if (detected !== name) {
    throw new Error(`Expected ${name}, detected ${detected}`);
  }
}

console.log('Key detection spike passed.');
console.log('Sample estimate:', cMajor);
console.log('Next: integrate Meyda chroma in Phase 3; binary templates are not sufficient alone.');
