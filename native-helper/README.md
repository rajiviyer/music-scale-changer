# Native Helper

Local companion app for **fast MP3 export** (~2–3 minutes for a typical song).

Uses **yt-dlp** to download YouTube audio and **ffmpeg** to apply pitch shift — same idea as YTMP3 + Audacity, but automated from the extension.

## Requirements

Install and add to your PATH:

- [yt-dlp](https://github.com/yt-dlp/yt-dlp)
- [ffmpeg](https://ffmpeg.org/) (includes `ffprobe`)

Verify:

```bash
pnpm check-tools
```

## Run

From the repo root:

```bash
pnpm helper
```

Or from this folder:

```bash
pnpm install
pnpm start
```

The server listens on `http://127.0.0.1:38472`.

Keep it running while using **Download MP3 (fast)** in the extension popup.
