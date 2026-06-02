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
}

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
  | { type: 'STATE'; payload: { connection: ConnectionState; video?: VideoMetadata; spike?: SpikeResult } }
  | { type: 'RUN_MEDIA_SPIKE'; payload: { semitones: number } }
  | { type: 'RUN_TAB_CAPTURE_SPIKE'; payload: { semitones: number; tabId: number } }
  | { type: 'PROCESS_TAB_CAPTURE'; payload: { semitones: number; streamId: string } }
  | { type: 'SPIKE_RESULT'; payload: SpikeResult }
  | { type: 'SET_SEMITONES'; payload: { semitones: number } }
  | { type: 'OPEN_OFFSCREEN' };

export function sendMessage<T extends Message['type']>(
  message: Extract<Message, { type: T }>,
): Promise<Extract<Message, { type: T }> extends { payload: infer P } ? P : void> {
  return chrome.runtime.sendMessage(message).then((response) => response?.payload);
}
