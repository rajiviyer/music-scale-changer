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

export type PageKind = 'youtube' | 'web' | 'unsupported';

/**
 * YouTube watch/Shorts pages, or any ordinary web page (your own site, localhost, a local file).
 * Other YouTube pages (home, search) and browser/extension pages are unsupported.
 */
export function getPageKind(url?: string): PageKind {
  if (!url) {
    return 'unsupported';
  }
  if (isYouTubeWatchUrl(url)) {
    return 'youtube';
  }
  try {
    const { protocol, hostname } = new URL(url);
    if (isYouTubeHost(url) || hostname === 'chromewebstore.google.com' || hostname === 'chrome.google.com') {
      return 'unsupported';
    }
    return protocol === 'http:' || protocol === 'https:' || protocol === 'file:' ? 'web' : 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export function isSupportedPage(url?: string): boolean {
  return getPageKind(url) !== 'unsupported';
}

/** Match pattern covering every page of a site (all ports), for "always enable on this site". */
export function siteMatchPattern(url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') {
      return null;
    }
    return `${protocol}//${hostname}/*`;
  } catch {
    return null;
  }
}

export function siteScriptId(pattern: string): string {
  return `msc-site:${pattern}`;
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

/** The built content-script files (also used to enable the extension on other sites). */
export function contentScriptFiles(): string[] {
  const manifest = chrome.runtime.getManifest();
  return (
    manifest.content_scripts?.find((entry) => entry.matches?.some((match) => match.includes('/watch')))?.js ?? []
  );
}

export interface SiteStatus {
  /** null when the page can't be remembered (e.g. a local file). */
  pattern: string | null;
  enabled: boolean;
}

export async function getSiteStatus(url: string): Promise<SiteStatus> {
  const pattern = siteMatchPattern(url);
  if (!pattern) {
    return { pattern: null, enabled: false };
  }
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [siteScriptId(pattern)] });
  return { pattern, enabled: scripts.length > 0 };
}

/** Run the content script on every page of this site from now on (permission is requested by the popup). */
export async function setSiteEnabled(url: string, enabled: boolean): Promise<SiteStatus> {
  const pattern = siteMatchPattern(url);
  if (!pattern) {
    return { pattern: null, enabled: false };
  }
  const id = siteScriptId(pattern);
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (enabled && existing.length === 0) {
    await chrome.scripting.registerContentScripts([
      { id, matches: [pattern], js: contentScriptFiles(), runAt: 'document_idle', persistAcrossSessions: true },
    ]);
  } else if (!enabled && existing.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  }
  return { pattern, enabled };
}

export async function ensureYouTubeContentScript(tabId: number): Promise<boolean> {
  if (await pingContentScript(tabId)) {
    return true;
  }

  const files = contentScriptFiles();

  if (!files.length) {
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

  // The injected loader imports the real script asynchronously; give it a moment to start listening.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await pingContentScript(tabId)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
