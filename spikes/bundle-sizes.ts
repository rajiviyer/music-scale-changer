/**
 * Phase 0 spike: measure dependency footprint for export/encode path.
 * Run: pnpm spike:bundle-sizes
 */

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function dirSize(path: string): number {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    total += entry.isDirectory() ? dirSize(full) : statSync(full).size;
  }
  return total;
}

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const root = new URL('..', import.meta.url).pathname;
const packages = [
  '@soundtouchjs/audio-worklet',
  'lamejs',
  '@ffmpeg/ffmpeg',
  '@ffmpeg/util',
  'tone',
  'meyda',
];

console.log('Phase 0 bundle footprint (installed package sizes):\n');
for (const pkg of packages) {
  const path = join(root, 'node_modules', ...pkg.split('/'));
  try {
    console.log(`${pkg.padEnd(30)} ${kb(dirSize(path))}`);
  } catch {
    console.log(`${pkg.padEnd(30)} (missing)`);
  }
}

console.log('\nNotes:');
console.log('- @soundtouchjs/audio-worklet processor ~170 KB minified (pitch shift, chosen for Phase 2).');
console.log('- lamejs is small (~100 KB) but MP3 encode is CPU-heavy at realtime capture speeds.');
console.log('- @ffmpeg/ffmpeg core WASM is multi-MB; lazy-load only when user starts video export.');
console.log('- Tone.js is larger; keep as fallback spike only unless SoundTouch gaps appear.');
