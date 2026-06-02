export const YOUTUBE_CONTENT_SCRIPT_ID = 'msc-youtube';

/** URLs where pitch shifting applies */
export function isYouTubeWatchUrl(url?: string): boolean {
  if (!url) {
    return false;
  }
  try {
    const { hostname, pathname } = new URL(url);
    if (!hostname.endsWith('youtube.com') && hostname !== 'youtu.be') {
      return false;
    }
    if (hostname === 'youtu.be') {
      return pathname.length > 1;
    }
    return pathname.startsWith('/watch') || pathname.startsWith('/shorts/');
  } catch {
    return false;
  }
}

export function isYouTubeHost(url?: string): boolean {
  if (!url) {
    return false;
  }
  try {
    const { hostname } = new URL(url);
    return hostname.endsWith('youtube.com') || hostname === 'youtu.be';
  } catch {
    return false;
  }
}

export async function pingContentScript(tabId: number): Promise<boolean> {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    return Boolean(response?.ok);
  } catch {
    return false;
  }
}

export async function ensureYouTubeContentScript(tabId: number): Promise<boolean> {
  if (await pingContentScript(tabId)) {
    return true;
  }

  const manifest = chrome.runtime.getManifest();
  const files = manifest.content_scripts?.find((entry) =>
    entry.matches?.some((match) => match.includes('youtube.com')),
  )?.js;

  if (!files?.length) {
    return false;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [...files],
    });
  } catch {
    return false;
  }

  return pingContentScript(tabId);
}
