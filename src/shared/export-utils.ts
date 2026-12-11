/** Maximum export length (15 minutes). */
export const MAX_EXPORT_SECONDS = 15 * 60;

export const DEFAULT_MP3_KBPS = 128;

export function sanitizeExportBasename(title: string): string {
  const slug = title
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 80);
  return slug || 'youtube-audio';
}

export function pitchSuffix(semitones: number, fineTuneCents: number): string {
  const total = semitones + fineTuneCents / 100;
  if (total === 0) {
    return 'original';
  }
  const rounded = Math.round(total * 10) / 10;
  return `${rounded >= 0 ? '+' : ''}${rounded}st`;
}

export function buildMp3Filename(title: string, semitones: number, fineTuneCents: number): string {
  return buildExportFilename(title, semitones, fineTuneCents, 'mp3');
}

export function buildExportFilename(
  title: string,
  semitones: number,
  fineTuneCents: number,
  extension: 'mp3' | 'mp4' | 'webm',
): string {
  return `${sanitizeExportBasename(title)}_${pitchSuffix(semitones, fineTuneCents)}.${extension}`;
}

export function float32ToInt16(samples: Float32Array): Int16Array {
  const int16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    int16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return int16;
}

/** Rough minimum for a few seconds of 128 kbps MP3. */
export const MIN_MP3_BYTES = 8 * 1024;

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    const chunk = bytes.subarray(i, Math.min(i + 0x8000, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/*
 * Extension messages (runtime ports and sendMessage) are JSON-serialised: an ArrayBuffer or
 * typed array arrives as {}. Binary data crosses as base64 text instead.
 */
export function float32ToBase64(samples: Float32Array): string {
  return arrayBufferToBase64(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength).slice().buffer);
}

export function base64ToFloat32(base64: string): Float32Array {
  const bytes = base64ToBytes(base64);
  return new Float32Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 4));
}

/** Service-worker-safe MP3 download (no URL.createObjectURL). */
export async function downloadMp3Base64(base64: string, filename: string): Promise<void> {
  const url = `data:audio/mpeg;base64,${base64}`;
  await chrome.downloads.download({
    url,
    filename,
    saveAs: true,
  });
}
