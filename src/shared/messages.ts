export type ConnectionState =
  | 'idle'
  | 'needs_playback'
  | 'connected_direct'
  | 'connected_tab_capture'
  | 'pitch_unavailable'
  | 'error';

export interface VideoMetadata {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  /** 'youtube' for YouTube watch pages, 'web' for any other page. */
  site: 'youtube' | 'web';
  /** Direct http(s) address of the video file (web pages only); fast mode downloads this. */
  sourceUrl?: string;
  /** Why the browser won't let the extension process this video's audio, if it won't. */
  audioBlockedReason?: string;
}

export type KeyDetectionStatus = 'idle' | 'analyzing' | 'ready' | 'low_confidence';

export interface KeyDetectionPayload {
  status: KeyDetectionStatus;
  detectedKey?: string;
  confidence: number;
  targetKey?: string;
  manualKey?: string;
}

export interface PlayerStatePayload {
  connection: ConnectionState;
  video?: VideoMetadata;
  semitones: number;
  fineTuneCents: number;
  pitchActive: boolean;
  audioMode: 'none' | 'direct' | 'tab_capture';
  statusMessage?: string;
  keyDetection: KeyDetectionPayload;
  export: ExportStatePayload;
}

export type ExportFormat = 'mp3' | 'mp4';

export type ExportStatus = 'idle' | 'recording' | 'encoding' | 'done' | 'error';

export interface ExportStatePayload {
  status: ExportStatus;
  elapsedSec: number;
  totalSec: number;
  message?: string;
}

export const EMPTY_EXPORT_STATE: ExportStatePayload = {
  status: 'idle',
  elapsedSec: 0,
  totalSec: 0,
};

/** @deprecated Phase 0 spike type — kept for tab capture responses */
export interface SpikeResult {
  ok: boolean;
  method: 'media_element' | 'tab_capture';
  message: string;
  latencyMs?: number;
}

export type Message =
  | { type: 'PING' }
  | { type: 'PONG'; payload: { ok: true } }
  | { type: 'ENSURE_CONTENT_SCRIPT'; payload: { tabId: number } }
  | { type: 'GET_STATE' }
  | { type: 'STATE'; payload: PlayerStatePayload }
  | { type: 'SET_PITCH'; payload: { semitones: number; fineTuneCents?: number } }
  | { type: 'RESET_PITCH' }
  | { type: 'MUTE_PAGE_AUDIO'; payload: { muted: boolean } }
  | { type: 'ENABLE_TAB_CAPTURE'; payload: { semitones: number; fineTuneCents: number; tabId: number } }
  | { type: 'RUN_TAB_CAPTURE_SPIKE'; payload: { semitones: number; tabId: number } }
  | { type: 'PROCESS_TAB_CAPTURE'; payload: { semitones: number; streamId: string } }
  | { type: 'PITCH_RESULT'; payload: { ok: boolean; message: string } }
  | { type: 'SPIKE_RESULT'; payload: SpikeResult }
  | { type: 'SET_SEMITONES'; payload: { semitones: number } }
  | { type: 'GLOBAL_SETTINGS_UPDATED'; payload: Record<string, never> }
  | { type: 'SET_TARGET_KEY'; payload: { targetKey: string | null } }
  | { type: 'SET_MANUAL_KEY'; payload: { manualKey: string | null } }
  | { type: 'APPLY_TARGET_KEY' }
  | { type: 'OPEN_OFFSCREEN' }
  | { type: 'OFFSCREEN_PING' }
  | { type: 'ACTIVATE' }
  | { type: 'DEACTIVATE'; payload: { releaseUi?: boolean } }
  | { type: 'ENABLE_KEY_DETECTION' }
  | { type: 'DISABLE_KEY_DETECTION' }
  | { type: 'START_AUDIO_EXPORT'; payload: { tabId: number; kbps?: number; format?: ExportFormat } }
  | { type: 'STOP_AUDIO_EXPORT'; payload: { tabId: number } }
  | { type: 'CANCEL_AUDIO_EXPORT'; payload: { tabId: number; reason?: string } }
  | { type: 'EXPORT_RESULT'; payload: { ok: boolean; message: string; filename?: string } }
  | { type: 'EXPORT_PCM_CHUNK'; payload: { buffer: ArrayBuffer; length: number } }
  | { type: 'EXPORT_ENCODE_BEGIN'; payload: { sampleRate: number; kbps: number; filename: string } }
  | { type: 'EXPORT_ENCODE_END' }
  | { type: 'EXPORT_ENCODE_FAILED'; payload: { message: string } }
  | { type: 'EXPORT_ENCODE_COMPLETE'; payload: { base64: string; filename: string } }
  | { type: 'GET_SITE_STATUS'; payload: { url: string } }
  | { type: 'SET_SITE_ENABLED'; payload: { url: string; enabled: boolean } }
  | { type: 'GET_COMPANION_STATUS' }
  | {
      type: 'START_NATIVE_EXPORT';
      payload: { url: string; format: ExportFormat; semitones: number; fineTuneCents: number; filename: string };
    }
  | { type: 'CANCEL_NATIVE_EXPORT' }

export const CONNECTION_LABELS: Record<ConnectionState, string> = {
  idle: 'Waiting for a video…',
  needs_playback: 'Press Play on the video to start',
  connected_direct: 'Connected — pitch shift active',
  connected_tab_capture: 'Connected via tab capture',
  pitch_unavailable: 'Pitch change unavailable for this video',
  error: 'Something went wrong',
};

export const EMPTY_KEY_DETECTION: KeyDetectionPayload = {
  status: 'idle',
  confidence: 0,
};
