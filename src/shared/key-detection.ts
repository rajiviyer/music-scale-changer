/**
 * Krumhansl-Kessler key profiles for major/minor key estimation from chroma vectors.
 * Used by Phase 0 spike and Phase 3 automatic detection.
 */

export const KEY_NAMES = [
  'C major',
  'C# major',
  'D major',
  'D# major',
  'E major',
  'F major',
  'F# major',
  'G major',
  'G# major',
  'A major',
  'A# major',
  'B major',
  'C minor',
  'C# minor',
  'D minor',
  'D# minor',
  'E minor',
  'F minor',
  'F# minor',
  'G minor',
  'G# minor',
  'A minor',
  'A# minor',
  'B minor',
] as const;

export type KeyName = (typeof KEY_NAMES)[number];

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function rotate(profile: number[], steps: number): number[] {
  const n = profile.length;
  const s = ((steps % n) + n) % n;
  return [...profile.slice(s), ...profile.slice(0, s)];
}

function correlate(a: number[], b: number[]): number {
  const meanA = a.reduce((s, v) => s + v, 0) / a.length;
  const meanB = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den === 0 ? 0 : num / den;
}

export interface KeyEstimate {
  key: KeyName;
  confidence: number;
  correlations: Array<{ key: KeyName; score: number }>;
}

export function estimateKeyFromChroma(chroma: number[]): KeyEstimate {
  if (chroma.length !== 12) {
    throw new Error(`Expected chroma length 12, got ${chroma.length}`);
  }

  const correlations: Array<{ key: KeyName; score: number }> = [];

  for (let i = 0; i < 12; i += 1) {
    correlations.push({
      key: KEY_NAMES[i],
      // Template for tonic i: profile[0] (the tonic weight) lands on pitch class i.
      score: correlate(chroma, rotate(MAJOR_PROFILE, -i)),
    });
  }

  for (let i = 0; i < 12; i += 1) {
    correlations.push({
      key: KEY_NAMES[i + 12],
      // Template for tonic i: profile[0] (the tonic weight) lands on pitch class i.
      score: correlate(chroma, rotate(MINOR_PROFILE, -i)),
    });
  }

  correlations.sort((a, b) => b.score - a.score);
  const best = correlations[0];
  const second = correlations[1] ?? best;
  const confidence = best.score > 0 ? (best.score - second.score) / best.score : 0;

  return {
    key: best.key,
    confidence: Math.max(0, Math.min(1, confidence)),
    correlations: correlations.slice(0, 5),
  };
}

export function semitonesBetweenKeys(from: KeyName, to: KeyName): number {
  const fromIndex = KEY_NAMES.indexOf(from) % 12;
  const toIndex = KEY_NAMES.indexOf(to) % 12;
  let delta = toIndex - fromIndex;
  if (delta > 6) delta -= 12;
  if (delta < -6) delta += 12;
  return delta;
}
