/**
 * Optional companion app ("fast mode").
 *
 * If the companion is installed, Chrome launches it on demand through native messaging —
 * the user never starts it manually. The service worker owns fast exports end to end
 * (start → progress → download), so closing the popup does not lose a download.
 */
import type { ExportFormat } from '../shared/messages';
import {
  cancelNativeExportJob,
  checkNativeHelperHealth,
  getNativeExportJob,
  nativeExportDownloadUrl,
  startNativeExport,
} from '../shared/native-helper-client';

export const NATIVE_HOST_NAME = 'com.music_scale_changer.helper';
export const NATIVE_EXPORT_STATE_KEY = 'nativeExportState';

const READY_TIMEOUT_MS = 20_000;
/** Close the native port (letting the companion exit) after this long with nothing to do. */
const IDLE_RELEASE_MS = 2 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

export interface CompanionStatus {
  installed: boolean;
  ready: boolean;
  message: string;
}

export interface NativeExportState {
  status: 'idle' | 'running' | 'done' | 'error';
  format?: ExportFormat;
  progress: number;
  message: string;
}

export interface NativeExportRequest {
  url: string;
  format: ExportFormat;
  semitones: number;
  fineTuneCents: number;
  filename: string;
}

let port: chrome.runtime.Port | null = null;
let statusPromise: Promise<CompanionStatus> | null = null;
let holds = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let cancelRequested = false;
let currentJobId: string | null = null;

function scheduleIdleRelease(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
  }
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (holds > 0) {
      return;
    }
    try {
      port?.disconnect();
    } catch {
      // already closed
    }
    port = null;
    statusPromise = null;
  }, IDLE_RELEASE_MS);
}

function describeConnectError(error: string | undefined): CompanionStatus {
  const text = error ?? '';
  if (/not found/i.test(text)) {
    return {
      installed: false,
      ready: false,
      message: 'Companion app not installed.',
    };
  }
  if (/forbidden/i.test(text)) {
    return {
      installed: true,
      ready: false,
      message: 'Companion app is installed for a different extension — run its Install.cmd again.',
    };
  }
  return {
    installed: true,
    ready: false,
    message: `Companion app did not start${text ? `: ${text}` : '.'}`,
  };
}

function launchCompanion(): Promise<CompanionStatus> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (status: CompanionStatus): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(status);
      }
    };

    let nativePort: chrome.runtime.Port;
    try {
      nativePort = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (error) {
      settle(describeConnectError(error instanceof Error ? error.message : String(error)));
      return;
    }

    const timer = setTimeout(() => {
      try {
        nativePort.disconnect();
      } catch {
        // ignore
      }
      settle({ installed: true, ready: false, message: 'Companion app did not respond.' });
    }, READY_TIMEOUT_MS);

    nativePort.onMessage.addListener((message: { type?: string; toolsOk?: boolean; message?: string }) => {
      if (message.type === 'ready') {
        port = nativePort;
        settle(
          message.toolsOk
            ? { installed: true, ready: true, message: 'Fast mode on (companion app).' }
            : {
                installed: true,
                ready: false,
                message: 'Companion app is missing yt-dlp/ffmpeg — run its Install.cmd again.',
              },
        );
      } else if (message.type === 'error') {
        settle({ installed: true, ready: false, message: message.message ?? 'Companion app failed to start.' });
      }
    });

    nativePort.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError?.message;
      if (port === nativePort) {
        port = null;
        statusPromise = null;
      }
      settle(describeConnectError(error));
    });
  });
}

async function connect(): Promise<CompanionStatus> {
  // Dev: `pnpm helper` may already be serving the API.
  if (!port) {
    const health = await checkNativeHelperHealth();
    if (health.ok) {
      return { installed: true, ready: true, message: 'Fast mode on (helper running).' };
    }
  }
  const status = await launchCompanion();
  if (!status.ready) {
    statusPromise = null;
  }
  return status;
}

/** Launches the companion if needed. Cheap to call repeatedly. */
export function getCompanionStatus(): Promise<CompanionStatus> {
  statusPromise ??= connect();
  scheduleIdleRelease();
  return statusPromise;
}

async function setState(state: NativeExportState): Promise<void> {
  await chrome.storage.session.set({ [NATIVE_EXPORT_STATE_KEY]: state });
}

export async function readNativeExportState(): Promise<NativeExportState> {
  const stored = await chrome.storage.session.get(NATIVE_EXPORT_STATE_KEY);
  return (stored[NATIVE_EXPORT_STATE_KEY] as NativeExportState | undefined) ?? {
    status: 'idle',
    progress: 0,
    message: '',
  };
}

function waitForDownload(downloadId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(onChanged);
      reject(new Error('Saving the file took too long.'));
    }, DOWNLOAD_TIMEOUT_MS);
    const onChanged = (delta: chrome.downloads.DownloadDelta): void => {
      if (delta.id !== downloadId || !delta.state) {
        return;
      }
      if (delta.state.current === 'complete') {
        clearTimeout(timer);
        chrome.downloads.onChanged.removeListener(onChanged);
        resolve();
      } else if (delta.state.current === 'interrupted') {
        clearTimeout(timer);
        chrome.downloads.onChanged.removeListener(onChanged);
        reject(new Error('Saving the file was interrupted.'));
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);
  });
}

export async function runNativeExport(request: NativeExportRequest): Promise<void> {
  const current = await readNativeExportState();
  if (current.status === 'running') {
    throw new Error('A download is already in progress.');
  }

  holds += 1;
  cancelRequested = false;
  const label = request.format.toUpperCase();
  try {
    await setState({ status: 'running', format: request.format, progress: 0, message: 'Starting companion app…' });
    const status = await getCompanionStatus();
    if (!status.ready) {
      throw new Error(status.message);
    }

    const job = await startNativeExport(request);
    currentJobId = job.id;

    for (;;) {
      if (cancelRequested) {
        await cancelNativeExportJob(job.id).catch(() => undefined);
        await setState({ status: 'idle', format: request.format, progress: 0, message: 'Download cancelled.' });
        return;
      }
      const update = await getNativeExportJob(job.id);
      if (update.status === 'error') {
        throw new Error(update.error ?? update.message ?? 'Fast download failed.');
      }
      if (update.status === 'done') {
        break;
      }
      await setState({
        status: 'running',
        format: request.format,
        progress: update.progress,
        message: update.message,
      });
      await new Promise((resolve) => setTimeout(resolve, 700));
    }

    await setState({ status: 'running', format: request.format, progress: 100, message: `Saving ${label}…` });
    const downloadId = await chrome.downloads.download({
      url: nativeExportDownloadUrl(job.id),
      filename: request.filename,
      conflictAction: 'uniquify',
      saveAs: false,
    });
    await waitForDownload(downloadId);
    await setState({
      status: 'done',
      format: request.format,
      progress: 100,
      message: `Saved ${request.filename} to your Downloads folder.`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await setState({ status: 'error', format: request.format, progress: 0, message });
  } finally {
    currentJobId = null;
    holds -= 1;
    scheduleIdleRelease();
  }
}

export async function cancelNativeExport(): Promise<void> {
  cancelRequested = true;
  if (currentJobId) {
    await cancelNativeExportJob(currentJobId).catch(() => undefined);
  }
}

/** A service-worker restart ends any running export; don't leave the popup showing it forever. */
export async function recoverInterruptedExport(): Promise<void> {
  const state = await readNativeExportState();
  if (state.status === 'running') {
    await setState({ ...state, status: 'error', progress: 0, message: 'Download was interrupted — try again.' });
  }
}
