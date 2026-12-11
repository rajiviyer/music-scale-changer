export const NATIVE_HELPER_ORIGIN = 'http://127.0.0.1:38472';

export type NativeExportFormat = 'mp3' | 'mp4';

export interface NativeHelperHealth {
  ok: boolean;
  version?: string;
  message?: string;
}

export interface NativeExportJob {
  id: string;
  status: 'queued' | 'downloading' | 'pitching' | 'done' | 'error';
  message: string;
  progress: number;
  filename: string;
  error?: string;
}

export async function checkNativeHelperHealth(): Promise<NativeHelperHealth> {
  try {
    const response = await fetch(`${NATIVE_HELPER_ORIGIN}/v1/health`, { cache: 'no-store' });
    const payload = (await response.json()) as NativeHelperHealth;
    return { ...payload, ok: response.ok && payload.ok };
  } catch {
    return { ok: false, message: 'Native helper is not running.' };
  }
}

export async function startNativeExport(request: {
  url: string;
  format: NativeExportFormat;
  semitones: number;
  fineTuneCents: number;
  filename: string;
}): Promise<NativeExportJob> {
  const response = await fetch(`${NATIVE_HELPER_ORIGIN}/v1/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  const payload = (await response.json()) as { ok?: boolean; message?: string; job?: NativeExportJob };
  if (!response.ok || !payload.job) {
    throw new Error(payload.message ?? 'Native export failed to start.');
  }
  return payload.job;
}

export async function getNativeExportJob(jobId: string): Promise<NativeExportJob> {
  const response = await fetch(`${NATIVE_HELPER_ORIGIN}/v1/jobs/${jobId}`, { cache: 'no-store' });
  const payload = (await response.json()) as { ok?: boolean; message?: string; job?: NativeExportJob };
  if (!response.ok || !payload.job) {
    throw new Error(payload.message ?? 'Could not read export job.');
  }
  return payload.job;
}

/** Direct URL of a finished job's file, so chrome.downloads can stream it (no in-memory copy). */
export function nativeExportDownloadUrl(jobId: string): string {
  return `${NATIVE_HELPER_ORIGIN}/v1/jobs/${jobId}/download`;
}

export async function downloadNativeExportJob(jobId: string): Promise<ArrayBuffer> {
  const response = await fetch(`${NATIVE_HELPER_ORIGIN}/v1/jobs/${jobId}/download`, {
    cache: 'no-store',
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(payload?.message ?? 'Native export download failed.');
  }
  return response.arrayBuffer();
}

export async function cancelNativeExportJob(jobId: string): Promise<void> {
  await fetch(`${NATIVE_HELPER_ORIGIN}/v1/jobs/${jobId}`, { method: 'DELETE' });
}

export async function waitForNativeExportJob(
  jobId: string,
  onUpdate?: (job: NativeExportJob) => void,
  intervalMs = 1000,
): Promise<NativeExportJob> {
  for (;;) {
    const job = await getNativeExportJob(jobId);
    onUpdate?.(job);
    if (job.status === 'done') {
      return job;
    }
    if (job.status === 'error') {
      throw new Error(job.error ?? job.message ?? 'Native export failed.');
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
