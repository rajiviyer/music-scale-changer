# Architecture — Phase 0 Outcomes

> Music Scale Changer · Chrome MV3 extension · Node + pnpm + Vite + CRXJS

This document captures Phase 0 spike results, technology choices, and the target architecture for Phase 1+.

**Date:** 2026-06-02  
**Status:** Phase 0 complete (pending manual YouTube validation in Chrome)

---

## Phase 0 exit criteria checklist

| Criterion | Status | Notes |
|-----------|--------|-------|
| Repo builds with pnpm | ✅ | `pnpm build` → `dist/` |
| Extension loads unpacked | ✅ | Load `dist/` in `chrome://extensions` |
| Audio hook spike implemented | ✅ | Content script + popup “Test media element hook” |
| Tab capture fallback spike | ✅ | SW → offscreen + `getMediaStreamId` |
| Pitch engine chosen | ✅ | `@soundtouchjs/audio-worklet` |
| Key detection approach chosen | ✅ | Meyda chroma + Krumhansl-Schmuckler (see below) |
| Export path evaluated | ✅ | lamejs (MP3) + lazy ffmpeg.wasm (video) |
| Permissions documented | ✅ | [PERMISSIONS.md](./PERMISSIONS.md) |
| Privacy policy draft | ✅ | [PRIVACY_POLICY.md](./PRIVACY_POLICY.md) |

**Manual step:** Open a playing YouTube video, run both spikes from the popup, confirm audible pitch shift.

---

## Build tooling

| Choice | Rationale |
|--------|-----------|
| **Node + pnpm** | User preference; fast installs; MV3 ecosystem compatibility |
| **Vite 8** | Fast dev/build; good WASM/`?url` asset handling |
| **@crxjs/vite-plugin** | MV3 manifest bundling, HMR for extension dev |
| **TypeScript** | Shared types across content/background/popup/offscreen |

### Commands

```bash
pnpm install
pnpm dev      # watch build → dist/
pnpm build    # production build
pnpm spike:key-detection
pnpm spike:bundle-sizes
```

### Repo layout

```
music-scale-changer/
├── manifest.config.ts      # MV3 manifest (CRXJS)
├── vite.config.ts
├── src/
│   ├── background/         # service worker
│   ├── content/            # YouTube content script
│   ├── popup/              # Phase 0 spike UI
│   ├── offscreen/          # tab capture + future encode
│   └── shared/             # messages, pitch graph, key detection
├── spikes/                 # Node spike scripts
├── docs/
├── dist/                   # build output (load in Chrome)
└── native-helper/          # reserved for Phase 4 hybrid export
```

---

## Audio connection strategy

Following [Transpose](https://transpose.video/faq/) and similar extensions:

### Primary path — direct media element (preferred)

```
YouTube <video> → createMediaElementSource() → SoundTouchNode → destination
```

**Implementation:** `src/content/youtube.ts` + `src/shared/pitch-graph.ts`

**Expected behavior:** Works on YouTube when playback has started. Same pattern used by Transpose, KeyPitch, Tonika.

**Known limits:**

- One `MediaElementSource` per element per page lifetime (we dispose/recreate on SPA navigation via `yt-navigate-finish`).
- User gesture may be required to resume `AudioContext` (handled in spike).

### Fallback — tab capture

```
chrome.tabCapture.getMediaStreamId → offscreen getUserMedia → SoundTouchNode → destination
```

**When:** Direct hook throws or site uses non-standard routing (“Pitch not available” in Transpose).

**Tradeoffs (documented by Transpose):**

- 200–400 ms latency typical for pitch buffering
- Possible A/V desync — show warning in UI
- User must approve capture prompt

**Implementation:** `src/background/service-worker.ts` → `src/offscreen/offscreen.ts`

---

## Pitch engine evaluation (Task 0.7)

| Engine | Latency | Quality | MV3 / worklet | Bundle | Decision |
|--------|---------|---------|---------------|--------|----------|
| **@soundtouchjs/audio-worklet** | Good (worklet thread) | Strong for ±12 st | ✅ Native AudioWorklet | ~170 KB processor | **Selected** |
| Tone.js PitchShift | Moderate | Good | ✅ | ~500 KB+ | Fallback candidate |
| Rubber Band WASM | Good offline | Excellent | ⚠️ Heavier integration | Multi-MB | Defer unless SoundTouch insufficient |
| playbackRate only (Varispeed) | Minimal | Best for ±1–2 st | ✅ | None | Optional future mode |

**Decision:** Use **SoundTouchNode** with `pitchSemitones` AudioParam for Phase 2 live transposition.

**Reference tuning:** Support A4 = 440 Hz fine-tune in Phase 2 UI (Transpose pattern).

---

## Key detection evaluation (Task 0.8)

| Approach | Pros | Cons | Decision |
|----------|------|------|----------|
| **Meyda chroma + K-S profiles** | Small, runs in browser, no ML model | Imperfect on modulations / EDM | **Selected for v1** |
| Essentia.js | Accurate | Large WASM, complex build | Defer |
| TensorFlow.js key model | Can improve accuracy | Model size, inference cost | Defer to v2 |

**Implementation:** `src/shared/key-detection.ts` (Krumhansl-Schmuckler) + Meyda in content/offscreen analyzer (Phase 3).

**Spike:** `pnpm spike:key-detection` — 24/24 synthetic major/minor profiles pass.

**UX requirements (Phase 3):**

- Show confidence; allow manual key override
- Re-analyze with hysteresis over 15–30 s windows
- Compute semitone delta: detected key → target key

---

## Export / encode evaluation (Task 0.9)

| Component | Role | Size (installed) | Decision |
|-----------|------|------------------|----------|
| **lamejs** | MP3 encode | ~100 KB | Phase 4 audio export |
| **@ffmpeg/ffmpeg** | Video mux (H.264/AAC) | Multi-MB WASM | Lazy-load Phase 5 only |
| MediaRecorder (WebM) | Intermediate capture | Built-in | Bridge before MP3/ffmpeg |

**Spike:** `pnpm spike:bundle-sizes`

### Phase 4 — audio-only MP3

1. Branch processed audio to `MediaStreamDestination`
2. Record in real time while video plays (or OfflineAudioContext for clip mode later)
3. Encode PCM → MP3 via lamejs in offscreen doc
4. `chrome.downloads.download`

### Phase 5 — video + retuned audio

1. Capture video via `video.captureStream()` or canvas fallback (spike in Phase 5)
2. Mux with ffmpeg.wasm in offscreen doc (lazy import)
3. Offer MP4 download

### Hybrid fallback (Phase 4+ optional)

If browser export exceeds practical duration (>15 min), optional native helper (`native-helper/`) using yt-dlp + ffmpeg — same pattern as [MP3 Extractor](https://github.com/sergiopesch/mp3). Not in Phase 0 scope.

---

## Runtime architecture (Phase 1+ target)

```mermaid
flowchart LR
  subgraph YouTubeTab
    V[video element]
    CS[content script]
    V --> CS
  end

  subgraph Extension
    POP[popup]
    SW[service worker]
    OFF[offscreen doc]
    POP <--> SW
    SW <--> OFF
    CS <--> SW
  end

  CS -->|direct| PG[pitch graph]
  OFF -->|tab capture| PG
  PG --> OUT[speakers / recorder]
```

### Message flow

Shared types in `src/shared/messages.ts`. Content script owns direct hook; service worker orchestrates tab capture and offscreen lifecycle.

---

## Chrome manifest summary

See `manifest.config.ts` and [PERMISSIONS.md](./PERMISSIONS.md).

- MV3 service worker (module)
- Content scripts: `youtube.com/watch*`, `/shorts/*`
- Offscreen document for capture/encode
- Permissions: `activeTab`, `storage`, `offscreen`, `tabCapture`, `downloads`

---

## Risks validated in Phase 0

| Risk | Phase 0 finding | Mitigation |
|------|-----------------|------------|
| YouTube blocks media hook | Unlikely for standard player; fallback exists | Tab capture path implemented |
| Pitch shift latency | Inherent to time-stretch (~200 ms class) | SoundTouch worklet; warn in UI |
| Key detection accuracy | Synthetic tests pass; real music TBD | Confidence + manual override |
| ffmpeg bundle size | Multi-MB | Lazy-load on export only |
| Web Store + download | Transpose avoids download entirely | Disclaimer + user-initiated export |

---

## Decisions log

| ID | Decision | Phase |
|----|----------|-------|
| D1 | Pitch: `@soundtouchjs/audio-worklet` | 0.7 ✅ |
| D2 | Key: Meyda + K-S (`key-detection.ts`) | 0.8 ✅ |
| D3 | Export: pure browser first; hybrid helper optional | 0.9 ✅ |
| D4 | UI: popup for v1; side panel Phase 6 | 0 ✅ |
| D5 | Analyze **original** (pre-shift) audio for key detection | 0 ✅ |

---

## Next steps → Phase 1

1. Harden YouTube player selectors and SPA re-bind logic
2. Connection state machine in service worker (single source of truth)
3. Move pitch graph lifecycle to offscreen for direct hook too (optional, reduces content script CPU)
4. Remove “spike” wording from popup; add production connection UX

See [../TASKS.md](../TASKS.md) for full task checklist.
