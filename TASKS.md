# Music Scale Changer — Task Tracker

> Chrome browser extension for YouTube: automatically detect musical key/scale, transpose audio in real time, and download retuned audio (MP3) or video (muxed with retuned audio).

**Last updated:** 2026-06-02  
**Status legend:** `[ ]` todo · `[~]` in progress · `[x]` done · `[-]` cancelled/deferred

---

## Requirements (locked)

| Area | Decision |
|------|----------|
| Browser (v1) | Chrome (Manifest V3); Firefox later |
| Target site | YouTube watch pages (extend to YouTube Music later) |
| Scale detection | Automatic (with manual override) |
| Live playback | Real-time pitch transposition while video plays |
| Download — audio | MP3 with applied transposition |
| Download — video | Original video + retuned audio muxed |
| Repo | `music-scale-changer` |

---

## Lessons from existing extensions

Research reference: [Transpose FAQ](https://transpose.video/faq/), [Transpose getting started](https://transpose.video/blog/getting-started-transpose/), [KeyPitch](https://www.keypitch.app/extension), [Tonika](https://chromewebstore.google.com/detail/tonika-%E2%80%94-youtube-pitch-sh/dpiliabiboofiapfipdpcoemkpnpfnon), [MP3 Extractor](https://github.com/sergiopesch/mp3).

### Already solved elsewhere (reuse patterns, don’t reinvent)

| Challenge | How others solve it | Apply to us |
|-----------|---------------------|-------------|
| Hooking YouTube audio | Connect to `<video>` / media element via content script after playback starts | Primary audio path |
| Sites blocking direct access | **Tab capture fallback** (`chrome.tabCapture`); user approves capture prompt | Required fallback when “Pitch not available” |
| Pitch shift without speed change | Time-stretch engine (Transpose Pro: premium low-latency engine; Classic: ~200–400 ms buffer) | Evaluate SoundTouch.js, Rubber Band WASM, or Tone.js PitchShift; plan low-latency mode |
| Semitone + fine-tune UI | ±12 semitones default; extended ±36; cents/Hz fine-tune | Match for manual override; auto-detect sets initial value |
| Connection UX | Clear states: “Start playback”, “No media”, “Pitch not available → Use tab capture” | Copy troubleshooting flow |
| Per-video settings | Auto Save / Remember settings in `chrome.storage` keyed by video ID | Persist detected key + user offset per video |
| Performance glitches | Recommend 48 kHz, close tabs, offscreen doc for heavy work | Document + optimize early |
| A/V sync under pitch shift | Accept buffer delay in v1; optional low-latency mode later | Show “audio may lag video” when using tab capture or classic engine |

### Not solved by Transpose / KeyPitch / Tonika (our unique work)

| Challenge | Notes |
|-----------|-------|
| **Automatic key/scale detection** | Competitors use manual semitone slider only; we need chroma/key estimation pipeline |
| **Download retuned MP3** | Transpose explicitly disallows saving YouTube streams (ToS); we must implement + disclose legal risk |
| **Download video + retuned audio** | No mainstream extension combines live pitch shift + muxed export; needs ffmpeg.wasm or native helper |
| **End-to-end export at scale** | Full-length encode of processed audio is CPU/memory heavy; needs progress UI and chunking strategy |

### Download architecture options (decide in Phase 4)

| Approach | Pros | Cons |
|----------|------|------|
| **A. Pure browser** — record processed Web Audio → lamejs MP3; ffmpeg.wasm for video mux | No external deps; stays in extension | Slow for long videos; large WASM bundle |
| **B. Local native helper** — optional companion app (yt-dlp + ffmpeg) like MP3 Extractor | Fast, reliable MP3/video | Extra install step; not pure extension |
| **C. Hybrid** — browser record for short clips; helper for full tracks | Practical UX | Two code paths to maintain |

**Recommendation:** Start with **A** for MVP (audio-only, reasonable length cap); spike **B** if full-track export is too slow.

---

## Architecture (target)

```
┌─────────────────────────────────────────────────────────────┐
│  YouTube tab                                                 │
│  ┌──────────────┐     ┌─────────────────────────────────┐   │
│  │ <video>      │────▶│ Content script                  │   │
│  └──────────────┘     │  · detect player / video ID     │   │
│                       │  · inject UI overlay (optional) │   │
│                       └──────────────┬──────────────────┘   │
└──────────────────────────────────────┼──────────────────────┘
                                       │ chrome.runtime messages
┌──────────────────────────────────────┼──────────────────────┐
│  Extension                            ▼                      │
│  ┌─────────────┐   ┌──────────────────────────────────┐   │
│  │ Popup /     │   │ Service worker                    │   │
│  │ Side panel  │◀─▶│  · state, storage, tab capture    │   │
│  └─────────────┘   └──────────────┬───────────────────┘   │
│                                    │                         │
│                       ┌────────────▼───────────────────┐   │
│                       │ Offscreen document              │   │
│                       │  · Web Audio graph              │   │
│                       │  · pitch shifter                │   │
│                       │  · key detection analyzer       │   │
│                       │  · MediaRecorder / encode queue │   │
│                       └────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

---

## Phase 0 — Project setup & research

- [x] **0.1** Initialize repo structure (`extension/`, `docs/`, optional `native-helper/`)
- [x] **0.2** Choose build tooling (Vite 6 + CRXJS, Node + pnpm)
- [x] **0.3** Draft `manifest.json` (MV3): permissions, host permissions, offscreen, side panel
- [x] **0.4** Document required Chrome permissions and justify each (minimize for Web Store review)
  - `activeTab`, `storage`, `offscreen`, `tabCapture` (fallback only)
  - Host: `*://www.youtube.com/*`
- [x] **0.5** Spike: confirm `createMediaElementSource()` works on YouTube `<video>` in 2026
- [x] **0.6** Spike: confirm tab capture + pitch shift path when direct hook fails
- [x] **0.7** Spike: evaluate pitch engines (latency vs quality table)
  - Candidates: SoundTouch WASM, Rubber Band, `@soundtouchjs/audio-worklet`, Tone.js
- [x] **0.8** Spike: evaluate key detection libraries
  - Candidates: Meyda + Krumhansl-Schmuckler, Essentia.js, tensorflow.js key model
- [x] **0.9** Spike: MP3 encode (lamejs) and ffmpeg.wasm bundle size / performance
- [x] **0.10** Write `docs/ARCHITECTURE.md` with spike outcomes and final choices
- [x] **0.11** Add privacy policy draft (required for Chrome Web Store; mention download/ToS)

**Exit criteria:** Audio hook proven on YouTube; pitch engine + key detection candidates chosen; build loads unpacked in Chrome.
_(Manual: load `dist/` in Chrome and run popup spikes on a playing YouTube video.)_

---

## Phase 1 — Extension shell & YouTube integration

### 1.1 Chrome extension scaffold

- [x] **1.1.1** Create MV3 manifest (name, version, icons, action popup)
- [x] **1.1.2** Service worker: message routing, connection state machine
- [x] **1.1.3** Popup UI skeleton (connected / disconnected / error states)
- [x] **1.1.4** Content script: inject only on `youtube.com/watch*` and `youtube.com/shorts/*`
- [x] **1.1.5** Detect YouTube SPA navigation (`yt-navigate-finish`) and re-bind player

### 1.2 Media element connection (Transpose-style primary path)

- [x] **1.2.1** Locate YouTube player `<video>` element reliably (handle DOM changes)
- [x] **1.2.2** Wait for user playback before connecting (match Transpose “Start playback” UX)
- [x] **1.2.3** Extract metadata: video ID, title, channel, duration
- [x] **1.2.4** Report connection status to popup (`connected`, `no_media`, `needs_playback`)
- [x] **1.2.5** Handle player teardown on navigation / ad transitions

### 1.3 Tab capture fallback

- [x] **1.3.1** Detect when direct media hook fails → show “Use tab capture” CTA
- [x] **1.3.2** Implement `chrome.tabCapture` flow with user permission prompt
- [x] **1.3.3** Route tab audio through same processing graph as direct path
- [x] **1.3.4** Mute original tab audio when tab capture active (avoid double audio)
- [x] **1.3.5** Document A/V desync warning in UI for tab capture mode

### 1.4 Settings & persistence

- [x] **1.4.1** `chrome.storage.local`: per-video settings (video ID → semitones, fine-tune, target key)
- [x] **1.4.2** Global settings: extended range (±36), default reference tuning (A4 = 440 Hz)
- [x] **1.4.3** Auto Save on change; Auto Reset on new video (toggleable, Transpose-style)

**Exit criteria:** Extension connects to playing YouTube video; popup shows video title and connection state; tab capture fallback works.

---

## Phase 2 — Real-time pitch / scale change

### 2.1 Web Audio processing graph

- [ ] **2.1.1** Offscreen document for audio context (avoid service worker limitations)
- [x] **2.1.2** Build graph: `MediaElementSource | TabCapture → PitchShifter → Destination`
- [x] **2.1.3** Preserve YouTube player controls (play/pause/seek still work)
- [x] **2.1.4** Handle seek: flush pitch shifter buffers on `seeked` event
- [x] **2.1.5** Handle sample rate changes / suspend-resume on tab backgrounding

### 2.2 Pitch control UI

- [x] **2.2.1** Semitone slider ±12 (extend to ±36 in settings)
- [x] **2.2.2** Fine-tune control (cents or Hz offset from A4)
- [x] **2.2.3** Reset to original pitch button
- [x] **2.2.4** Display current transposition (`+3 st`, `-5 st`)
- [ ] **2.2.5** Keyboard shortcuts (optional): `,` / `.` for ±1 semitone

### 2.3 Audio quality & performance

- [ ] **2.3.1** Benchmark latency on mid-range hardware; document expected delay
- [x] **2.3.2** Mitigate clicks/glitches on parameter changes (ramp semitones)
- [ ] **2.3.3** Optional “Low latency” mode toggle (quality tradeoff)
- [ ] **2.3.4** CPU guard: warn if device struggles (drop quality preset)

**Exit criteria:** User hears pitch-shifted audio in real time on YouTube with stable playback for full song.

---

## Phase 3 — Automatic key / scale detection

### 3.1 Analysis pipeline

- [x] **3.1.1** Tap post-processed or pre-processed audio into analyzer node (decide: analyze original pitch)
- [x] **3.1.2** Accumulate chroma / HPCP features over sliding window (e.g. 4–8 s hops)
- [x] **3.1.3** Implement key estimation (Krumhansl-Schmuckler or library equivalent)
- [x] **3.1.4** Map result to key name (e.g. `G major`, `E minor`) + confidence score
- [x] **3.1.5** Re-run analysis periodically; stabilize with hysteresis (avoid flicker)

### 3.2 Detection UX

- [x] **3.2.1** Show detected key + confidence in popup (“Detected: A minor (72%)”)
- [x] **3.2.2** Spinner / “Analyzing…” state for first N seconds of playback
- [x] **3.2.3** Manual override: user picks key from dropdown (12 major + 12 minor)
- [x] **3.2.4** Target key selector: compute semitone delta automatically (detected → target)
- [x] **3.2.5** “Apply target key” button sets pitch shifter to computed offset
- [x] **3.2.6** Handle low confidence: prompt user to confirm or select manually

### 3.3 Validation

- [ ] **3.3.1** Curate test set: 10–20 YouTube clips across genres with known keys
- [ ] **3.3.2** Log detection accuracy metrics in dev mode
- [ ] **3.3.3** Tune window size / thresholds based on test results
- [ ] **3.3.4** Document known failure modes (atonal, heavy distortion, modulations)

**Exit criteria:** For majority of test clips, detected key is correct or within relative mode; user can set target key in ≤2 clicks.

---

## Phase 4 — Download: audio-only MP3

### 4.1 Recording pipeline

- [x] **4.1.1** Branch processed audio for capture (ScriptProcessor tap on pitch graph output)
- [x] **4.1.2** Full-track export: auto-seek to start, play through, encode on video end (real-time)
- [x] **4.1.3** Sync start/stop with video play/pause; handle seeks (seek cancels export)
- [x] **4.1.4** Progress UI: elapsed / total duration, cancel button
- [ ] **4.1.5** Optional: clip mode (record current loop region only)

### 4.2 MP3 encoding

- [x] **4.2.1** Integrate lamejs (or chosen encoder) in offscreen doc
- [x] **4.2.2** Stream PCM chunks to encoder; avoid holding full float buffer in memory
- [x] **4.2.3** Output `.mp3` with sensible filename (`{title}_+3st.mp3`)
- [x] **4.2.4** Trigger download via `chrome.downloads` API
- [ ] **4.2.5** Bitrate setting (128 / 192 / 320 kbps) — default 192 kbps only for now

### 4.3 Limits & legal UX

- [x] **4.3.1** First-run disclaimer: user responsibility / YouTube ToS warning
- [x] **4.3.2** Configurable max duration warning (e.g. >15 min) — auto-stop at 15 min
- [x] **4.3.3** Error recovery: tab closed, capture lost, encode failure (basic messages)

**Exit criteria:** User downloads MP3 of full song (or clip) at current transposition; file plays correctly in standard players.

---

## Phase 5 — Download: video + retuned audio

### 5.1 Video track capture

- [x] **5.1.1** Spike: `video.captureStream()` vs canvas draw loop vs tab capture video track — captureStream + MediaRecorder (MP4)
- [ ] **5.1.2** Choose approach that survives YouTube DRM/UI constraints
- [ ] **5.1.3** Maintain sync between captured video frames and processed audio

### 5.2 Muxing

- [x] **5.2.1** Integrate ffmpeg.wasm (or native helper) for mux — native helper (ffmpeg, video stream copy)
- [x] **5.2.2** Support output formats: MP4 (H.264 + AAC) minimum; WebM optional
- [ ] **5.2.3** Progress UI for mux stage (separate from record stage)
- [ ] **5.2.4** Memory cap strategy for long videos (chunk mux or native helper)

### 5.3 UX

- [x] **5.3.1** Download menu: “Audio only (MP3)” vs “Video + retuned audio (MP4)”
- [ ] **5.3.2** Estimate output file size before starting
- [ ] **5.3.3** Background export notification when user switches tabs

**Exit criteria:** User receives playable video file with retuned audio aligned within acceptable sync tolerance.

---

## Phase 6 — Polish, testing & release

### 6.1 UI/UX

- [ ] **6.1.1** Side panel UI (more room than popup) — optional upgrade
- [ ] **6.1.2** In-page mini controller overlay on YouTube (optional)
- [ ] **6.1.3** Dark/light theme matching YouTube
- [ ] **6.1.4** Onboarding tooltip tour (install → play → detect → transpose → download)

### 6.2 Testing

- [ ] **6.2.1** Manual test matrix: direct hook vs tab capture × short vs long video × download both modes
- [ ] **6.2.2** Automated unit tests for key detection algorithm (offline audio fixtures)
- [ ] **6.2.3** Automated integration tests where feasible (Puppeteer + unpacked extension)
- [ ] **6.2.4** Regression checklist for YouTube DOM changes

### 6.3 Chrome Web Store

- [ ] **6.3.1** Extension icons (16/48/128) and promo images
- [ ] **6.3.2** Store listing copy (emphasize practice/transposition; disclose download carefully)
- [ ] **6.3.3** Privacy policy hosted URL
- [ ] **6.3.4** Permission justification for reviewers (especially `tabCapture`, `downloads`)
- [ ] **6.3.5** Beta release via unlisted listing or `%LocalExtensionSettings%` dev install doc

### 6.4 Documentation

- [ ] **6.4.1** `README.md`: install, usage, troubleshooting (mirror Transpose FAQ sections)
- [ ] **6.4.2** `docs/TROUBLESHOOTING.md`: connection errors, tab capture, sync delay
- [ ] **6.4.3** Developer setup guide for contributors

**Exit criteria:** Extension installable from Chrome Web Store (or documented sideload); core flows stable on current YouTube.

---

## Phase 7 — Firefox & future (deferred)

- [ ] **7.1** Port manifest to MV3 Firefox-compatible subset (`browser_specific_settings`)
- [ ] **7.2** Replace/adapt Chrome-only APIs (`offscreen`, `tabCapture` differences)
- [ ] **7.3** YouTube Music support
- [x] **7.4** Optional native companion for fast full-track export (Windows)
- [ ] **7.5** Cloud sync of per-video settings (account system — large scope)

---

## Risk register

| ID | Risk | Likelihood | Impact | Mitigation |
|----|------|------------|--------|------------|
| R1 | YouTube DOM/player changes break hook | High | High | Robust selectors; tab capture fallback; monitor + quick patch process |
| R2 | Key detection inaccurate on many tracks | Medium | Medium | Confidence UI; manual override; target-key workflow |
| R3 | Full-track MP3/video export too slow in browser | High | High | Progress UX; duration limits; optional native helper (Phase 4 spike) |
| R4 | Chrome Web Store rejection (permissions / download) | Medium | High | Minimal permissions; clear privacy policy; user-initiated download disclaimer |
| R5 | YouTube ToS / legal concerns on download feature | High | Medium | Prominent disclaimer; personal use framing; consider audio-only for practice |
| R6 | A/V lip sync issues with pitch buffer | Medium | Medium | Tab capture warning; low-latency mode; document expected behavior |
| R7 | ffmpeg.wasm / lamejs bundle size | Medium | Low | Lazy-load WASM on first export; code-split offscreen doc |

---

## Open decisions

| ID | Question | Options | Decision |
|----|----------|---------|----------|
| D1 | Pitch engine | SoundTouch, Rubber Band, Tone.js | `@soundtouchjs/audio-worklet` ✅ |
| D2 | Key detection lib | Essentia.js, Meyda+K-S, ML model | Meyda + K-S ✅ |
| D3 | Export architecture | Pure browser vs hybrid helper | Pure browser first ✅ |
| D4 | Primary UI surface | Popup vs side panel | Popup v1 ✅ |
| D5 | Detection input | Original vs processed audio | Original (pre-shift) ✅ |

---

## Milestone summary

| Milestone | Phases | Deliverable |
|-----------|--------|-------------|
| **M0 — Feasibility** | 0 | Spikes documented; extension loads |
| **M1 — Live transpose** | 1–2 | Real-time pitch shift on YouTube |
| **M2 — Smart transpose** | 3 | Auto key detect + target key |
| **M3 — Audio export** | 4 | Download retuned MP3 |
| **M4 — Video export** | 5 | Download video + retuned audio |
| **M5 — Release** | 6 | Chrome Web Store ready |
| **M6 — Firefox** | 7 | Cross-browser port |

---

## Progress log

| Date | Update |
|------|--------|
| 2026-06-02 | Task document created. Requirements locked. Research notes from Transpose/KeyPitch/Tonika incorporated. |
| 2026-06-02 | **Phase 1–2 started.** Production popup (sliders, reset), per-video storage, tab capture CTA. |
| 2026-12-11 | Helper pitch fix (keeps tempo). MP4 export: in-browser MediaRecorder recording + fast companion path. Companion becomes a native-messaging host (auto-launched) packaged as a Windows exe + installer. Extension ID pinned via manifest key. |
| 2026-12-11 | Target-key picker (song key + change-to key, apply). Own-page support: any page with a `<video>` (activeTab, optional per-site auto-enable), CORS/file:// detection with explanation, fast mode via the video file URL. Demo page + generated demo song. Fixes: key analyzer kept restarting (lost detected key), slower/steadier detection, MP3 export sent audio as ArrayBuffer over JSON messaging (arrived empty). Companion API: extension origins only, http(s) links only, safe filenames. |

---

## References

- [Transpose FAQ — tab capture, latency, export policy](https://transpose.video/faq/)
- [Transpose — getting started](https://transpose.video/blog/getting-started-transpose/)
- [KeyPitch YouTube extension](https://www.keypitch.app/extension)
- [MP3 Extractor (yt-dlp + ffmpeg local helper pattern)](https://github.com/sergiopesch/mp3)
- [Chrome MV3 offscreen documents](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
- [Chrome tabCapture API](https://developer.chrome.com/docs/extensions/reference/api/tabCapture)
