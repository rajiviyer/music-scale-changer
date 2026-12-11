# Music Scale Changer

Chrome extension (MV3) for music practice: it **detects a song's key**, **changes the key in real time** on YouTube and your own pages, and **saves practice versions (MP3 or MP4)** of music you own or have rights to.

## For users

Hand out the two zips that `pnpm package` writes to `release/`:

1. **MusicScaleChanger-Extension.zip** (required): unzip, open `chrome://extensions`, turn on
   Developer mode, **Load unpacked**, and pick the folder.
2. **MusicScaleChanger-Companion.zip** (optional, Windows): unzip and double-click **Install.cmd** once.
   Chrome then starts the companion automatically whenever it's needed.

| | Without companion | With companion (fast mode) |
|---|---|---|
| Live pitch / key change | ✅ | ✅ |
| Save MP3 / MP4 | ✅ Recorded while the video plays (takes as long as the video; keep the tab open) | ✅ About a minute, full quality, popup can be closed |

The extension is distributed as a zip (Load unpacked) rather than through the Chrome Web Store.

Please use it only with music you own or have permission to use, and follow the terms of the sites you use it on.

### Changing key

The popup detects the song's key while it plays. Pick a key under **Change to** and press
**Apply target key** (or set the song key yourself under **Song key** if detection is unsure).
The setting is remembered per video.

### Your own web page

Works on any page with a `<video>`: open the page, play the video, click the extension icon.
Tick **Always enable on <site>** to have it start automatically there (Chrome asks once).

- The video file must be served from the **same site** as the page, or from a server that sends
  CORS headers with `crossorigin` on the `<video>` tag. Otherwise the browser silences processed
  audio, so the extension leaves the video alone and explains why in the popup.
- Pages opened as `file://` don't work; serve them from a local web server.
- Fast mode downloads the video file's own address. Streamed videos (no direct file) are recorded
  while they play instead.

Try it with the demo page (a small song library): `pnpm demo:media` once (Python 3 with numpy, scipy, Pillow and tinysoundfont, plus ffmpeg; the free GeneralUser GS SoundFont is downloaded on first run), then `pnpm demo` and open http://localhost:5180/.

## Development

Prerequisites: Node.js 20+, pnpm 9+, Chrome 126+ (for MP4 recording).

```bash
pnpm install
pnpm dev            # watch build to dist/ → Load unpacked
pnpm helper         # optional: run the companion API in a terminal (uses yt-dlp/ffmpeg on PATH)
pnpm package        # build release/ zips (extension + companion .exe + installer)
```

The extension ID is pinned by the public key in `extension-identity.json` so the companion's
native-messaging registration matches on every machine. The private key is in `keys/` (gitignored);
keep it safe. `node scripts/generate-extension-key.mjs --force` makes a new one, which changes the ID.

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Watch build to `dist/` |
| `pnpm build` | Production build |
| `pnpm package` | Build `release/` (extension zip + Windows companion zip) |
| `pnpm helper` | Run the companion API in a terminal (dev) |
| `pnpm helper:exe` | Build only the companion executable |
| `pnpm spike:key-detection` | Run key detection unit spike |
| `pnpm spike:native-export` | Smoke test: export via the companion API |
| `pnpm demo` | Serve the demo page on http://localhost:5180/ |
| `pnpm demo:media` | Compose four original demo songs and render their music videos into `demo/media/` |
| `pnpm showcase:record` / `showcase:edit` | Film and edit the showcase video (see `showcase/README.md`) |
| `tsx spikes/extension-download-smoke.ts` | Smoke test: both download paths in Chromium |
| `tsx spikes/demo-page-smoke.ts` | Smoke test on the demo page: key detection, target key, all downloads, site toggle |

## Docs

- [TASKS.md](./TASKS.md) — full task tracker
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Phase 0 outcomes & tech choices
- [docs/PERMISSIONS.md](./docs/PERMISSIONS.md) — Chrome permission justifications
- [docs/PRIVACY_POLICY.md](./docs/PRIVACY_POLICY.md) — privacy policy draft

## Stack

Node · pnpm · TypeScript · Vite · CRXJS · SoundTouch AudioWorklet · Meyda · lamejs · MediaRecorder · optional companion (Node SEA + yt-dlp + ffmpeg, native messaging)
