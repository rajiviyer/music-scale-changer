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

console.log('Key detection spike passed.');
console.log('Sample estimate:', cMajor);
console.log('Next: integrate Meyda chroma in Phase 3; binary templates are not sufficient alone.');
