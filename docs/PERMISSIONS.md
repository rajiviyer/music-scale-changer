# Chrome Extension Permissions

This document justifies each permission requested by **Music Scale Changer** for Chrome Web Store review and internal tracking.

## Required permissions

| Permission | Why we need it | When it is used |
|------------|----------------|-----------------|
| `activeTab` | Access the current tab (YouTube or any page with a video) when the user opens the popup. | User clicks the extension icon. |
| `storage` | Persist per-video transpose settings, detection results, and user preferences locally. | On setting change; on video load. |
| `offscreen` | Run Web Audio pitch processing and encoding off the service worker thread. | Tab capture fallback, MP3/video export (Phase 4+). |
| `tabCapture` | Fallback audio path when direct `<video>` hook is blocked (same pattern as [Transpose tab capture mode](https://transpose.video/faq/)). | Only after user clicks “Use tab capture” / tab capture spike. |
| `downloads` | Save exported MP3/MP4 files to the user’s Downloads folder. | User-initiated export only (Phase 4+). |
| `nativeMessaging` | Start the optional companion app (fast downloads) automatically; it is only reachable if the user installed it. | When the popup opens (status check) and during fast-mode downloads. |

## Host permissions

| Host | Why we need it |
|------|----------------|
| `*://www.youtube.com/*` | Inject content script on watch/shorts pages; connect to the YouTube player. |
| `http://127.0.0.1:38472/*` | Talk to the optional companion app’s local API (this computer only). |

## Optional host permissions

| Host | Why we need it |
|------|----------------|
| `*://*/*` | Requested one site at a time (e.g. `https://example.com/*`) only when the user ticks **Always enable on this site**; the content script is then registered for that site. Unticking removes the permission and the script. |

## Permissions we intentionally avoid (v1)

| Permission | Reason to avoid |
|------------|-----------------|
| `<all_urls>` | Too broad for Web Store review; use `activeTab` + explicit host permissions. |
| `history`, `cookies` | Not needed for audio processing. |
| Remote code / CDN WASM | MV3 requires bundled assets; WASM loaded from extension package only. |

## User-visible consent moments

1. **Install** — Chrome shows declared permissions in the Web Store listing.
2. **Always enable on a site** — Chrome asks for access to that one site.
3. **Tab capture** — Browser prompts when fallback capture starts (same as Transpose).
4. **Download** — Chrome standard download UI when export completes.

## Data handling summary

- Audio is processed **locally in the browser**.
- No audio is uploaded to our servers (we operate no backend in v1).
- See [PRIVACY_POLICY.md](./PRIVACY_POLICY.md) for store listing text.
