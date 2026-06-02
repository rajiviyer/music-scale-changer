# Privacy Policy (Draft)

**Music Scale Changer** — draft for Chrome Web Store listing. Update company name, contact email, and effective date before publication.

**Effective date:** _TBD_  
**Contact:** _privacy@example.com_

## Overview

Music Scale Changer is a Chrome extension that detects musical key, transposes audio in real time on YouTube, and optionally exports transposed audio or video. Processing happens on your device.

## Information we collect

### Information stored locally on your device

The extension may store, using Chrome’s `storage` API:

- YouTube video IDs and titles (for per-video settings)
- Transpose settings (semitones, target key, fine-tune)
- Key detection results and confidence scores
- Extension preferences (e.g. extended semitone range)

This data stays on your device unless you enable Chrome Sync for extensions (Google’s sync policy applies).

### Information we do not collect

We do **not** operate a backend that receives:

- YouTube account credentials
- Browsing history outside declared host permissions
- Raw audio recordings
- Analytics tied to your identity (v1)

## How we use information

Local storage is used only to:

- Restore your settings when you revisit a video
- Improve usability (remember last transpose offset)

## Audio processing and downloads

- Live transposition analyzes and modifies audio **in your browser**.
- If you use **Download**, the extension encodes processed audio/video locally and saves it via Chrome’s downloads API.
- Downloading content from YouTube may violate [YouTube’s Terms of Service](https://www.youtube.com/t/terms). You are responsible for how you use exported files. The extension displays a disclaimer before first export.

## Third-party services

YouTube is a third-party site. When you use the extension on YouTube, Google’s terms and privacy policy apply to your use of YouTube.

We do not embed third-party analytics SDKs in v1.

## Permissions

See [PERMISSIONS.md](./PERMISSIONS.md) for why each Chrome permission is requested.

## Tab capture

If direct player connection fails, you may opt into **tab capture**. Chrome will prompt for permission. Captured audio is processed locally and is not transmitted to us.

## Children’s privacy

The extension is not directed at children under 13.

## Changes

We may update this policy. Material changes will be reflected in the Web Store listing and updated effective date.

## Contact

Questions: _privacy@example.com_
