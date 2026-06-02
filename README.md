# Music Scale Changer

Chrome extension (MV3) that **detects musical key**, **transposes YouTube audio in real time**, and **exports retuned MP3 or video**.

## Status

**Phase 0 complete** — project scaffold, feasibility spikes, architecture decisions. See [TASKS.md](./TASKS.md) and [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

## Prerequisites

- Node.js 20+
- pnpm 9+
- Google Chrome 116+

## Setup

```bash
pnpm install
pnpm dev
```

Load the extension:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select the `dist/` folder

## Phase 0 manual validation

1. Open a **playing** YouTube watch page
2. Click the extension icon
3. **Test media element hook** — should pitch-shift audio (+2 semitones by default)
4. **Test tab capture fallback** — approve capture if prompted; audio should shift via offscreen processor

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Watch build to `dist/` |
| `pnpm build` | Production build |
| `pnpm spike:key-detection` | Run key detection unit spike |
| `pnpm spike:bundle-sizes` | Report encode dependency sizes |

## Docs

- [TASKS.md](./TASKS.md) — full task tracker
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Phase 0 outcomes & tech choices
- [docs/PERMISSIONS.md](./docs/PERMISSIONS.md) — Chrome permission justifications
- [docs/PRIVACY_POLICY.md](./docs/PRIVACY_POLICY.md) — privacy policy draft

## Stack

Node · pnpm · TypeScript · Vite · CRXJS · SoundTouch AudioWorklet · Meyda · lamejs · ffmpeg.wasm (lazy, Phase 5)
