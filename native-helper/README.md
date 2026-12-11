# Companion app (native helper)

Optional local app that makes downloads fast (about a minute for a song, full quality).
It uses **yt-dlp** to fetch the video and **ffmpeg** to change the pitch, for MP3 (audio only)
or MP4 (original video stream copied, audio pitch-shifted, so no video re-encode).

## How users get it

`pnpm package` (repo root) builds `release/MusicScaleChanger-Companion.zip`:

- `msc-helper.exe`: this app as a single executable (Node SEA), so no Node.js install is needed
- `Install.cmd`: installs to `%LOCALAPPDATA%\MusicScaleChanger` (no admin), downloads yt-dlp and ffmpeg
  into `bin\`, and registers the native-messaging host for Chrome and Edge
- `Uninstall.cmd`: removes it again

After installing, **Chrome launches it automatically** (`chrome.runtime.connectNative`) when the
extension needs it, and it exits by itself once Chrome closes the connection and no work is left.
yt-dlp self-updates at most once a day.

## Entry points

| File | Used by |
|------|---------|
| `src/host.ts` | Installed app: native-messaging host (starts the HTTP API, reports `ready`) |
| `src/server.ts` | Dev: `pnpm helper` runs the same HTTP API in a terminal |
| `src/http-server.ts` | HTTP API on `127.0.0.1:38472` (`/v1/export`, `/v1/jobs/:id`, `/v1/jobs/:id/download`) |

Tool lookup: `<exe dir>/bin` first (or `MSC_TOOLS_DIR`), then `PATH`.

## Dev

```bash
pnpm helper          # from the repo root; needs yt-dlp, ffmpeg, ffprobe on PATH
pnpm helper:check    # verify the tools are found
pnpm helper:exe      # build build/msc-helper.exe only
```
