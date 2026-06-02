export const YOUTUBE_CONTENT_SCRIPT_ID = 'msc-youtube';

/** Content script injection — watch and Shorts pages only */
export const YOUTUBE_WATCH_MATCHES = [
  '*://www.youtube.com/watch*',
  '*://youtube.com/watch*',
  '*://m.youtube.com/watch*',
  '*://music.youtube.com/watch*',
  '*://www.youtube.com/shorts/*',
  '*://youtube.com/shorts/*',
  '*://m.youtube.com/shorts/*',
];

/** Host permissions — all YouTube pages (tab capture, future features) */
export const YOUTUBE_HOST_MATCHES = [
  '*://www.youtube.com/*',
  '*://youtube.com/*',
  '*://m.youtube.com/*',
  '*://music.youtube.com/*',
];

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

export function getVideoIdFromUrl(url?: string): string | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    const fromQuery = parsed.searchParams.get('v');
    if (fromQuery) {
      return fromQuery;
    }
    const shortsMatch = parsed.pathname.match(/\/shorts\/([^/?]+)/);
    return shortsMatch?.[1] ?? null;
  } catch {
    return null;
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
    entry.matches?.some((match) => match.includes('/watch')),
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
