# Showcase video

Everything here is generated: original music, the demo page's videos, the voice-over and the edit.

The songs are composed in `music/compose.py` and played with real instrument samples from the free
[GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) SoundFont (downloaded once to
`showcase/build/sf/`; its licence allows any use in music).

| Step | Command | Output |
|---|---|---|
| Songs and music videos | `pnpm demo:media` | `demo/media/*.mp4`, posters, `catalog.json` |
| Voice model (once) | `python -m piper.download_voices --download-dir showcase/build/voices en_US-ryan-high` | Piper voice (male) |
| Film the scenes | `pnpm build`, `pnpm demo`, companion running, then `pnpm showcase:record` | `showcase/build/rec/` |
| Voice-over and edit | `pnpm showcase:edit` | `showcase/build/out/` |

Requirements: Python 3 with numpy, scipy, Pillow, `tinysoundfont` and `piper-tts`; ffmpeg with rubberband; Windows fonts (Segoe UI).

`showcase/build/out/` holds the finished video, captions (`.srt`), chapters and a thumbnail.
`youtube-description.md` is the video description; `release-notes.md` the GitHub release text.

Notes
- The scenes are recorded in headless Chromium with the real extension; Playwright cannot click the
  toolbar icon, so the recording grants the demo site access in the copied manifest instead.
- Screen recordings have no sound, so the music track is rebuilt from the recorded timeline (which
  song, where, at what pitch) with ffmpeg's rubberband pitch shifter. The media-player clip in the
  download scene is the real file the extension saved.
- The edit joins the parts with dissolves; the scenes filmed back to back (live key change to
  download) stay one continuous shot, and the music carries across with crossfades.
- Narration text: `video/narration.json`. Edit it and re-run both steps (scene lengths follow it).
