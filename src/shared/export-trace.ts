const STORAGE_KEY = 'mscExportTrace';
const MAX_LINES = 40;

export async function traceExport(step: string, detail?: string): Promise<void> {
  const line = `${new Date().toISOString().slice(11, 19)} ${step}${detail ? `: ${detail}` : ''}`;
  console.info('[music-scale-changer]', step, detail ?? '');

  try {
    const existing = (await chrome.storage.session.get(STORAGE_KEY))[STORAGE_KEY] as string[] | undefined;
    const next = [...(existing ?? []), line].slice(-MAX_LINES);
    await chrome.storage.session.set({ [STORAGE_KEY]: next });
  } catch {
    // storage unavailable in some contexts
  }
}

export async function readExportTrace(): Promise<string[]> {
  try {
    const existing = (await chrome.storage.session.get(STORAGE_KEY))[STORAGE_KEY] as string[] | undefined;
    return existing ?? [];
  } catch {
    return [];
  }
}

export async function clearExportTrace(): Promise<void> {
  try {
    await chrome.storage.session.remove(STORAGE_KEY);
  } catch {
    // ignore
  }
}
