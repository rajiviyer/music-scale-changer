export interface GlobalSettings {
  extendedRange: boolean;
  referenceA4: number;
  autoSave: boolean;
  autoReset: boolean;
  rememberSettings: boolean;
}

export interface VideoSettings {
  semitones: number;
  fineTuneCents: number;
  targetKey?: string;
}

export interface PlayerState {
  semitones: number;
  fineTuneCents: number;
}

export const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = {
  extendedRange: false,
  referenceA4: 440,
  autoSave: true,
  autoReset: true,
  rememberSettings: false,
};

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  semitones: 0,
  fineTuneCents: 0,
};

const GLOBAL_KEY = 'msc:global';
const LAST_PITCH_KEY = 'msc:lastPitch';
const videoKey = (videoId: string): string => `msc:v:${videoId}`;

export function getMaxSemitones(settings: GlobalSettings): number {
  return settings.extendedRange ? 36 : 12;
}

export async function loadGlobalSettings(): Promise<GlobalSettings> {
  const result = await chrome.storage.local.get(GLOBAL_KEY);
  return { ...DEFAULT_GLOBAL_SETTINGS, ...(result[GLOBAL_KEY] as GlobalSettings | undefined) };
}

export async function saveGlobalSettings(settings: GlobalSettings): Promise<void> {
  await chrome.storage.local.set({ [GLOBAL_KEY]: settings });
}

export async function loadVideoSettings(
  videoId: string,
  global: GlobalSettings,
): Promise<VideoSettings> {
  if (!videoId) {
    return { ...DEFAULT_VIDEO_SETTINGS };
  }

  const key = videoKey(videoId);
  const result = await chrome.storage.local.get([key, LAST_PITCH_KEY]);
  const stored = result[key] as VideoSettings | undefined;
  if (stored) {
    return { ...DEFAULT_VIDEO_SETTINGS, ...stored };
  }

  if (global.autoReset) {
    return { ...DEFAULT_VIDEO_SETTINGS };
  }

  if (global.rememberSettings && result[LAST_PITCH_KEY]) {
    return { ...DEFAULT_VIDEO_SETTINGS, ...(result[LAST_PITCH_KEY] as VideoSettings) };
  }

  return { ...DEFAULT_VIDEO_SETTINGS };
}

export async function saveVideoSettings(
  videoId: string,
  settings: VideoSettings,
  global: GlobalSettings,
): Promise<void> {
  if (!global.autoSave) {
    return;
  }

  const payload: Record<string, VideoSettings> = {
    [LAST_PITCH_KEY]: settings,
  };

  if (videoId) {
    payload[videoKey(videoId)] = settings;
  }

  await chrome.storage.local.set(payload);
}

export function clampSemitones(value: number, global: GlobalSettings): number {
  const max = getMaxSemitones(global);
  return Math.max(-max, Math.min(max, Math.round(value)));
}

export function clampFineTuneCents(value: number): number {
  return Math.max(-50, Math.min(50, Math.round(value)));
}

export function referenceA4Cents(referenceA4: number): number {
  if (referenceA4 <= 0) {
    return 0;
  }
  return (1200 * Math.log2(referenceA4 / 440));
}

export function effectivePitchSemitones(settings: VideoSettings, global?: GlobalSettings): number {
  const refCents = global ? referenceA4Cents(global.referenceA4) : 0;
  return settings.semitones + (settings.fineTuneCents + refCents) / 100;
}

export function formatTransposition(settings: VideoSettings): string {
  const total = effectivePitchSemitones(settings);
  if (total === 0) {
    return 'Original pitch';
  }
  const rounded = Math.round(total * 10) / 10;
  return `${rounded >= 0 ? '+' : ''}${rounded} st`;
}
