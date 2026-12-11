/**
 * Generate a copyright-free demo song video: a C major chord progression (C–Am–F–G) with
 * melody and bass, rendered with a note visualiser. Needs ffmpeg on PATH.
 *
 * Output: demo/media/demo-song.mp4 (replace it with your own song for the showcase video).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'demo/media');
const wavPath = resolve(outDir, 'demo-song.wav');
const mp4Path = resolve(outDir, 'demo-song.mp4');

const RATE = 44100;
const BPM = 96;
const BEAT = 60 / BPM;
const BARS = 16; // 4 rounds of the progression, about 40 s
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

// C major: I – vi – IV – V
const chords = [
  { bass: 36, notes: [60, 64, 67] }, // C
  { bass: 45, notes: [57, 60, 64] }, // Am
  { bass: 41, notes: [57, 60, 65] }, // F
  { bass: 43, notes: [59, 62, 67] }, // G
];
// A simple melody per bar (8 eighth notes), all in C major.
const melodies = [
  [72, 74, 76, 79, 76, 74, 72, 67],
  [69, 72, 76, 74, 72, 71, 69, 72],
  [77, 76, 74, 72, 69, 72, 74, 77],
  [79, 77, 74, 71, 74, 76, 74, 71],
];

const total = Math.ceil(BARS * 4 * BEAT * RATE) + RATE;
const mix = new Float32Array(total);

function addTone(startSec, durSec, hz, gain, harmonics) {
  const start = Math.floor(startSec * RATE);
  const len = Math.floor(durSec * RATE);
  for (let i = 0; i < len && start + i < total; i += 1) {
    const t = i / RATE;
    const env = Math.min(1, t / 0.01) * Math.exp(-3 * t / durSec); // quick attack, smooth decay
    let v = 0;
    for (let h = 0; h < harmonics.length; h += 1) {
      v += harmonics[h] * Math.sin(2 * Math.PI * hz * (h + 1) * t);
    }
    mix[start + i] += v * env * gain;
  }
}

for (let bar = 0; bar < BARS; bar += 1) {
  const chord = chords[bar % 4];
  const barStart = bar * 4 * BEAT;
  addTone(barStart, 4 * BEAT, midiHz(chord.bass), 0.22, [1, 0.5, 0.25]);
  for (let beat = 0; beat < 4; beat += 1) {
    for (const note of chord.notes) {
      addTone(barStart + beat * BEAT, BEAT * 0.95, midiHz(note), 0.07, [1, 0.3, 0.1]);
    }
  }
  if (bar >= 4) {
    melodies[bar % 4].forEach((note, i) => addTone(barStart + i * BEAT / 2, BEAT / 2, midiHz(note), 0.12, [1, 0.4, 0.2, 0.1]));
  }
}

const peak = mix.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
const pcm = Buffer.alloc(total * 2);
for (let i = 0; i < total; i += 1) {
  pcm.writeInt16LE(Math.round((mix[i] / peak) * 0.8 * 32767), i * 2);
}
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write('data', 36); header.writeUInt32LE(pcm.length, 40);

mkdirSync(outDir, { recursive: true });
writeFileSync(wavPath, Buffer.concat([header, pcm]));

execFileSync('ffmpeg', [
  '-v', 'error', '-y', '-i', wavPath,
  '-filter_complex', '[0:a]showcqt=s=1280x720:fps=30:bar_v=12:sono_v=24,format=yuv420p[v]',
  '-map', '[v]', '-map', '0:a',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '26',
  '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
  mp4Path,
], { stdio: 'inherit' });
rmSync(wavPath);
console.log(`Wrote ${mp4Path}`);
