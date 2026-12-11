/** Combined pitch shift in semitones (includes fine tune as fractional semitones). */
export function combinedSemitones(semitones: number, fineTuneCents: number): number {
  return semitones + fineTuneCents / 100;
}

export function pitchFactor(semitones: number, fineTuneCents: number): number {
  const total = combinedSemitones(semitones, fineTuneCents);
  if (total === 0) {
    return 1;
  }
  return Math.pow(2, total / 12);
}

/**
 * Split a tempo ratio into a chain of atempo filters, each within [0.5, 2.0]
 * (the range every ffmpeg build accepts), so ±36 semitone shifts still work.
 */
export function buildAtempoChain(ratio: number): string[] {
  const steps: string[] = [];
  let remaining = ratio;
  while (remaining > 2) {
    steps.push('atempo=2');
    remaining /= 2;
  }
  while (remaining < 0.5) {
    steps.push('atempo=0.5');
    remaining /= 0.5;
  }
  steps.push(`atempo=${remaining.toFixed(6)}`);
  return steps;
}

/**
 * Pitch shift that keeps the original duration:
 * asetrate changes pitch *and* speed by `factor`, aresample restores the sample rate,
 * then atempo(1/factor) undoes the speed change without touching pitch.
 */
export function buildPitchFilter(sampleRate: number, semitones: number, fineTuneCents: number): string {
  const factor = pitchFactor(semitones, fineTuneCents);
  const shiftedRate = Math.max(1, Math.round(sampleRate * factor));
  const actualFactor = shiftedRate / sampleRate;
  return [`asetrate=${shiftedRate}`, `aresample=${sampleRate}`, ...buildAtempoChain(1 / actualFactor)].join(',');
}
