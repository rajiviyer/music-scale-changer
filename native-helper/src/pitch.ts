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

export function buildPitchFilter(sampleRate: number, semitones: number, fineTuneCents: number): string {
  const factor = pitchFactor(semitones, fineTuneCents);
  const shiftedRate = Math.max(1, Math.round(sampleRate * factor));
  return `asetrate=${shiftedRate},aresample=${sampleRate}`;
}
