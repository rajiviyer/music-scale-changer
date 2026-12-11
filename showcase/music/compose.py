"""
Compose and render four original instrumentals for the demo page.

The notes are composed here; the sounds are real instrument recordings from the free GeneralUser GS
SoundFont (piano, electric piano, guitars, bass, strings, drum kits), played with human-like timing
and dynamics, then mixed: panning, reverb, bus compression and a limiter.

Each song: intro, verse, chorus, breakdown, chorus, outro, over a four-chord loop in its own key.
Output: <out>/<slug>.wav (44.1 kHz stereo, 16-bit) and <out>/catalog.json.

Usage: python compose.py <out_dir>
The SoundFont (32 MB) is downloaded once to showcase/build/sf/ if it is not there.
GeneralUser GS licence: free to use in music, private or commercial (see its LICENSE.txt).
"""
from __future__ import annotations

import json
import sys
import urllib.request
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import tinysoundfont
from scipy import signal

SR = 44100
SF_PATH = Path(__file__).resolve().parents[1] / 'build' / 'sf' / 'GeneralUser-GS.sf2'
SF_URL = 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2'
NOTE_INDEX = {'C': 0, 'C#': 1, 'D': 2, 'D#': 3, 'E': 4, 'F': 5, 'F#': 6, 'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11}
MAJOR = [0, 2, 4, 5, 7, 9, 11]
MINOR = [0, 2, 3, 5, 7, 8, 10]

# General MIDI drum keys
KICK, STICK, SNARE, CLAP, HAT, PEDAL_HAT, OPEN_HAT, CRASH, RIDE = 36, 37, 38, 39, 42, 44, 46, 49, 51
TOM_LO, TOM_MID, TOM_HI = 45, 47, 50


# ---------------------------------------------------------------- performance (note events)

class Part:
    """One instrument's performance: note and controller events, rendered from the SoundFont."""

    def __init__(self, name: str, preset: int, bank: int = 0, drums: bool = False, pan: float = 0.0,
                 gain: float = 1.0, send: float = 0.2, seed: int = 0):
        self.name, self.preset, self.bank, self.drums = name, preset, bank, drums
        self.pan, self.gain, self.send = pan, gain, send
        self.events: list[tuple[float, int, str, int, int]] = []
        self.rng = np.random.default_rng(seed)

    def note(self, t: float, dur: float, key: int, vel: float, jitter: float = 0.007) -> None:
        t = max(0.0, t + float(self.rng.normal(0, jitter)))
        v = int(np.clip(vel + self.rng.normal(0, 4), 1, 127))
        self.events.append((t, 1, 'on', int(key), v))
        if not self.drums:
            self.events.append((t + max(dur, 0.03), 0, 'off', int(key), 0))

    def cc(self, t: float, controller: int, value: int) -> None:
        self.events.append((max(0.0, t), 0, 'cc', controller, value))

    def render(self, frames: int, sf_bytes: bytes) -> np.ndarray:
        synth = tinysoundfont.Synth(samplerate=SR)
        sfid = synth.sfload(sf_bytes)
        synth.program_select(0, sfid, self.bank, self.preset, is_drums=self.drums)
        out = np.zeros((frames, 2), np.float32)
        pos = 0
        for t, _, kind, a, b in sorted(self.events, key=lambda e: (e[0], e[1])):
            i = min(frames, max(pos, int(t * SR)))
            if i > pos:
                out[pos:i] = np.frombuffer(synth.generate(i - pos), np.float32).reshape(-1, 2)
                pos = i
            if kind == 'on':
                synth.noteon(0, a, b)
            elif kind == 'off':
                synth.noteoff(0, a)
            else:
                synth.control_change(0, a, b)
        if pos < frames:
            out[pos:] = np.frombuffer(synth.generate(frames - pos), np.float32).reshape(-1, 2)
        stereo = out.T.copy()
        # balance (the SoundFont already places drums across the kit)
        stereo[0] *= np.cos((self.pan + 1) * np.pi / 4) * np.sqrt(2)
        stereo[1] *= np.sin((self.pan + 1) * np.pi / 4) * np.sqrt(2)
        return stereo * self.gain


# ---------------------------------------------------------------- harmony and melody

@dataclass
class Song:
    slug: str
    title: str
    tonic: str
    mode: str  # 'major' | 'minor'
    bpm: float
    degrees: list[int]  # chord roots as scale degrees (0-based)
    style: str  # 'ballad' | 'lofi' | 'pop' | 'synth'
    seed: int

    @property
    def key_name(self) -> str:
        return f'{self.tonic} {self.mode}'


SONGS = [
    Song('morning-light', 'Morning Light', 'C', 'major', 84, [0, 3, 0, 4], 'ballad', 11),
    Song('city-after-rain', 'City After Rain', 'A', 'minor', 78, [0, 5, 3, 4], 'lofi', 23),
    Song('open-road', 'Open Road', 'G', 'major', 108, [0, 3, 5, 4], 'pop', 37),
    Song('night-drive', 'Night Drive', 'E', 'minor', 104, [0, 3, 5, 4], 'synth', 41),
]

# Sections: (name, bars, melody, intensity 0-2)
FORM = [('intro', 4, None, 0), ('verse', 8, 'verse', 1), ('chorus', 8, 'chorus', 2),
        ('break', 4, None, 1), ('chorus', 8, 'chorus', 2), ('outro', 4, None, 0)]


def steps_of(song: Song) -> list[int]:
    return MAJOR if song.mode == 'major' else MINOR


def scale_midis(song: Song, low: int, high: int) -> list[int]:
    root = NOTE_INDEX[song.tonic]
    pcs = {(root + s) % 12 for s in steps_of(song)}
    return [m for m in range(low, high + 1) if m % 12 in pcs]


def chord_pcs(song: Song, degree: int, seventh: bool = False) -> list[int]:
    root, steps = NOTE_INDEX[song.tonic], steps_of(song)
    pcs = [(root + steps[(degree + k) % 7]) % 12 for k in ((0, 2, 4, 6) if seventh else (0, 2, 4))]
    if song.mode == 'minor' and degree == 4:
        pcs[1] = (pcs[1] + 1) % 12  # harmonic minor: major V (e.g. B major in E minor)
    return pcs


def voice(pcs: list[int], base: int) -> list[int]:
    """Stack the pitch classes upwards from the first one at or above `base`."""
    notes = [base + ((pcs[0] - base) % 12)]
    for pc in pcs[1:]:
        notes.append(notes[-1] + ((pc - notes[-1]) % 12 or 12))
    return notes


def close_voicing(pcs: list[int], centre: int) -> list[int]:
    """The inversion of the chord whose notes sit closest to `centre` (smooth voice leading)."""
    best = None
    for rot in range(len(pcs)):
        notes = voice(pcs[rot:] + pcs[:rot], centre - 7)
        score = abs(np.mean(notes) - centre)
        if best is None or score < best[0]:
            best = (score, notes)
    return best[1]


RHYTHMS = [  # beats (start, length) inside one 4/4 bar
    [(0, 1), (1, 1), (2, 1.5), (3.5, 0.5)],
    [(0, 1.5), (1.5, 0.5), (2, 1), (3, 1)],
    [(0, 0.5), (0.5, 0.5), (1, 1), (2, 2)],
    [(0, 2), (2, 1), (3, 1)],
    [(0.5, 0.5), (1, 1), (2, 0.5), (2.5, 1.5)],
    [(0, 0.75), (0.75, 0.75), (1.5, 0.5), (2, 2)],
]


def make_phrase(song: Song, rng: np.random.Generator, low: int, high: int, bars: int) -> list[tuple[float, float, int]]:
    """Melody notes (beat offset, beats, midi) for `bars` bars; the second half answers the first."""
    scale = scale_midis(song, low, high)
    notes: list[tuple[float, float, int]] = []
    current = scale[len(scale) // 2]
    half = bars // 2
    first: list[list[tuple[float, float, int]]] = []
    for bar in range(bars):
        degree = song.degrees[bar % 4]
        if half <= bar < bars - 1:
            for start, length, m in first[bar - half]:
                notes.append((bar * 4 + start, length, m))
            continue
        tones = set(chord_pcs(song, degree))
        rhythm = RHYTHMS[rng.integers(len(RHYTHMS))]
        bar_notes = []
        for i, (start, length) in enumerate(rhythm):
            idx = scale.index(min(scale, key=lambda m: abs(m - current)))
            if start in (0, 2):
                targets = [m for m in scale if m % 12 in tones and abs(m - current) <= 5]
                current = targets[rng.integers(len(targets))] if targets else scale[idx]
            else:
                current = scale[int(np.clip(idx + int(rng.choice([-2, -1, -1, 1, 1, 2])), 0, len(scale) - 1))]
            if bar == bars - 1 and i == len(rhythm) - 1:
                tonic_pc = NOTE_INDEX[song.tonic]
                current = min((m for m in scale if m % 12 == tonic_pc), key=lambda m: abs(m - current))
                length = 4 - start
            bar_notes.append((start, length, current))
        first.append(bar_notes)
        notes.extend((bar * 4 + s, l, m) for s, l, m in bar_notes)
    return notes


# ---------------------------------------------------------------- arrangement

def arrange(song: Song) -> tuple[list[Part], float, float]:
    rng = np.random.default_rng(song.seed)
    beat = 60 / song.bpm
    swing = 0.11 * beat if song.style == 'lofi' else 0.0

    def at(bar: int, b: float) -> float:
        frac = b % 1
        return (bar * 4 + b) * beat + (swing if abs(frac - 0.5) < 1e-6 else 0.0)

    s = song.seed
    if song.style == 'ballad':
        keys = Part('piano', 0, pan=-0.1, gain=1.0, send=0.28, seed=s)
        lead = Part('melody', 0, pan=0.1, gain=1.0, send=0.3, seed=s + 1)
        pad = Part('strings', 49, pan=0.25, gain=0.5, send=0.4, seed=s + 2)
        bass = Part('bass', 32, gain=0.75, send=0.08, seed=s + 3)
        drums = Part('drums', 40, bank=128, drums=True, gain=0.75, send=0.18, seed=s + 4)
        extra = None
    elif song.style == 'lofi':
        keys = Part('epiano', 4, pan=-0.15, gain=1.0, send=0.25, seed=s)
        lead = Part('melody', 11, pan=0.2, gain=0.8, send=0.3, seed=s + 1)
        pad = Part('strings', 49, pan=-0.3, gain=0.28, send=0.4, seed=s + 2)
        bass = Part('bass', 33, gain=0.95, send=0.05, seed=s + 3)
        drums = Part('drums', 32, bank=128, drums=True, gain=0.9, send=0.12, seed=s + 4)
        extra = None
    elif song.style == 'pop':
        keys = Part('acoustic', 25, pan=-0.35, gain=0.85, send=0.18, seed=s)
        lead = Part('melody', 78, pan=0.1, gain=0.55, send=0.3, seed=s + 1)
        pad = Part('organ', 49, pan=0.0, gain=0.25, send=0.35, seed=s + 2)
        bass = Part('bass', 33, gain=0.95, send=0.04, seed=s + 3)
        drums = Part('drums', 0, bank=128, drums=True, gain=0.9, send=0.12, seed=s + 4)
        extra = Part('electric', 27, pan=0.4, gain=0.55, send=0.25, seed=s + 5)
    else:  # synth
        keys = Part('pad', 89, pan=0.0, gain=0.75, send=0.3, seed=s)
        lead = Part('melody', 81, pan=0.05, gain=0.45, send=0.32, seed=s + 1)
        pad = Part('poly', 90, pan=-0.3, gain=0.3, send=0.3, seed=s + 2)
        bass = Part('bass', 38, gain=0.8, send=0.03, seed=s + 3)
        drums = Part('drums', 25, bank=128, drums=True, gain=0.9, send=0.1, seed=s + 4)
        extra = Part('arp', 80, pan=0.35, gain=0.3, send=0.35, seed=s + 5)

    melodies = {'verse': make_phrase(song, rng, 64 if song.mode == 'major' else 62, 76, 8),
                'chorus': make_phrase(song, rng, 67, 81, 8)}
    bar = 0
    for sec_i, (name, bars, melody, inten) in enumerate(FORM):
        next_section = FORM[sec_i + 1][0] if sec_i + 1 < len(FORM) else None
        for b in range(bars):
            n = bar + b
            t0 = at(n, 0)
            degree = song.degrees[b % 4]
            seventh = song.style == 'lofi' or (song.style == 'ballad' and degree in (3,) and inten)
            pcs = chord_pcs(song, degree, seventh)
            chord = close_voicing(pcs, 64 if song.style != 'synth' else 62)
            root = voice(pcs, 36)[0]
            if root > 43:
                root -= 12
            outro_fade = 1.0 if name != 'outro' else max(0.45, 1 - b * 0.15)
            last_bar = name == 'outro' and b == bars - 1
            fill = b == bars - 1 and next_section not in (None, 'outro') and inten > 0
            dyn = (0.8 + 0.2 * inten / 2) * outro_fade
            bar_len = 4 * beat

            # ---- harmony
            if song.style == 'ballad':
                keys.cc(t0 - 0.03, 64, 0)
                keys.cc(t0 + 0.05, 64, 127)
                lh = [root + 12, root + 19, root + 24, root + 28, root + 24, root + 16, root + 24, root + 12] if inten else [root + 12, root + 24]
                step = 4 / len(lh)
                for i, m in enumerate(lh):
                    keys.note(at(n, i * step), step * beat, m, (58 if i == 0 else 44) * dyn)
                for hit in ((0, 2) if inten else (0,)):
                    for k, m in enumerate(chord):
                        keys.note(at(n, hit) + 0.012 * k, 2 * beat, m, (52 if hit == 0 else 42) * dyn)
                if inten == 2:
                    for m in chord:
                        pad.note(t0, bar_len, m - 12 if m > 64 else m, 70 * dyn, 0)
            elif song.style == 'lofi':
                keys.cc(t0 - 0.03, 64, 0)
                keys.cc(t0 + 0.04, 64, 100)
                hits = [(0, 1.4), (1.5, 0.9), (2.5, 1.4)] if inten else [(0, 4)]
                for i, (hit, length) in enumerate(hits):
                    for k, m in enumerate(chord):
                        keys.note(at(n, hit) + 0.015 * k, length * beat, m, (68 if i == 0 else 56) * dyn)
                if inten:
                    for m in chord[:3]:
                        pad.note(t0, bar_len, m, 60, 0)
            elif song.style == 'pop':
                strum = voice([pcs[0], (pcs[0] + 7) % 12, pcs[0], pcs[1], pcs[2], pcs[0]], 40 if root % 12 >= 4 else 45)
                pattern = [(0, True), (1, True), (1.5, False), (2.5, False), (3, True), (3.5, False)] if inten else [(0, True), (2, True)]
                for hit, down in pattern:
                    shape = strum if down else strum[::-1][:4]
                    ring = (0.5 if hit % 1 else 1.0) * beat * (2 if not inten else 1)
                    for k, m in enumerate(shape):
                        keys.note(at(n, hit) + 0.009 * k, ring, m, (78 if down else 58) * dyn * (1.08 if hit in (0, 2) else 1))
                if inten == 2 and extra is not None:
                    arp = [chord[0] + 12, chord[1] + 12, chord[2] + 12, chord[1] + 12]
                    for i in range(8):
                        extra.note(at(n, i * 0.5), 0.45 * beat, arp[i % 4], 70 if i % 2 == 0 else 58)
                if inten == 2:
                    for m in chord:
                        pad.note(t0, bar_len, m, 56, 0)
            else:  # synth
                for m in chord:
                    keys.note(t0, bar_len * 0.98, m, 82 * dyn, 0)
                if inten and extra is not None:
                    arp = [chord[0] + 12, chord[1] + 12, chord[2] + 12, chord[1] + 24]
                    for i in range(16 if inten == 2 else 8):
                        sub = 4 / (16 if inten == 2 else 8)
                        extra.note(at(n, i * sub), sub * beat * 0.6, arp[i % 4], 78 if i % 4 == 0 else 60, 0.002)
                if inten == 2:
                    for hit in (0, 1.5, 3):
                        for m in chord:
                            pad.note(at(n, hit), 0.4 * beat, m + 12, 70, 0.003)

            # ---- bass
            if song.style == 'ballad':
                if inten:
                    bass.note(t0, 2 * beat * 0.95, root, 80 * dyn)
                    bass.note(at(n, 2), 2 * beat * 0.9, root + (7 if inten == 2 else 0), 70 * dyn)
                elif name == 'outro':
                    bass.note(t0, bar_len, root, 70 * dyn)
            elif song.style == 'lofi':
                nxt = voice(chord_pcs(song, song.degrees[(b + 1) % 4]), 36)[0]
                nxt = nxt - 12 if nxt > 43 else nxt
                bass.note(t0, 1.4 * beat, root, 92 * dyn)
                bass.note(at(n, 1.5), 0.9 * beat, root + 7, 72 * dyn)
                bass.note(at(n, 2.5), 0.9 * beat, root + 12 if inten else root, 76 * dyn)
                approach = nxt - 1 if nxt - 1 != root else nxt + 2
                bass.note(at(n, 3.5), 0.45 * beat, approach, 70 * dyn)
            elif song.style == 'pop':
                if inten:
                    for hit, length, off in ((0, 1.4, 0), (1.5, 0.45, 0), (2, 0.9, 0), (3, 0.45, 7), (3.5, 0.45, 12)):
                        bass.note(at(n, hit), length * beat, root + off, (96 if hit in (0, 2) else 78) * dyn)
                else:
                    bass.note(t0, bar_len * 0.95, root, 80 * dyn)
            else:
                if inten:
                    for i in range(8):
                        bass.note(at(n, i * 0.5), 0.42 * beat, root + (12 if i in (3, 7) else 0), 100 if i % 2 == 0 else 84, 0.002)
                else:
                    bass.note(t0, bar_len * 0.95, root, 90 * dyn)

            # ---- drums
            if last_bar:
                pass
            elif song.style == 'synth':
                if inten:
                    for k in range(4):
                        drums.note(at(n, k), 0.1, KICK, 112, 0.002)
                    for k in (1, 3):
                        drums.note(at(n, k), 0.1, CLAP, 100, 0.003)
                    for k in range(8 if inten == 1 else 16):
                        sub = 4 / (8 if inten == 1 else 16)
                        pos = k * sub
                        if inten == 2 and abs(pos % 1 - 0.5) < 1e-6:
                            drums.note(at(n, pos), 0.1, OPEN_HAT, 70, 0.002)
                        else:
                            drums.note(at(n, pos), 0.1, HAT, 72 if pos % 1 == 0 else 54, 0.002)
                elif name == 'intro' and b >= 2:
                    for k in range(8):
                        drums.note(at(n, k / 2), 0.1, HAT, 46 + 4 * k, 0.002)
            elif inten:
                if song.style == 'ballad':
                    kicks, back = [0, 2.5], (STICK if inten == 1 else SNARE)
                    cym = RIDE if inten == 2 else HAT
                    hats = [i / 2 for i in range(8)] if inten == 2 else [0, 1, 2, 3]
                elif song.style == 'lofi':
                    kicks, back, cym, hats = [0, 1.75, 2.5], SNARE, HAT, [i / 2 for i in range(8)]
                else:
                    kicks, back, cym = ([0, 1.5, 2, 2.75] if inten == 2 else [0, 2, 2.5]), SNARE, HAT
                    hats = [i / 2 for i in range(8)]
                for k in kicks:
                    drums.note(at(n, k), 0.1, KICK, 100 if k in (0, 2) else 80)
                for k in (1, 3):
                    drums.note(at(n, k), 0.1, back, (96 if inten == 2 else 80) * dyn)
                if song.style == 'lofi':
                    for g in (1.75, 3.5):  # ghost notes
                        drums.note(at(n, g), 0.1, SNARE, 34)
                for k in hats:
                    accent = 1.0 if k % 1 == 0 else 0.7
                    drums.note(at(n, k), 0.1, cym, 76 * accent * dyn)
                if fill:
                    drums.note(at(n, 3), 0.1, SNARE, 70)
                    for i, tom in enumerate((TOM_HI, TOM_HI, TOM_MID, TOM_LO) if song.style == 'pop' else (SNARE, SNARE, SNARE, SNARE)):
                        drums.note(at(n, 3) + i * beat / 4, 0.1, tom, 60 + 10 * i)
            elif name == 'intro' and b == bars - 1:
                for i in range(4):  # pick-up into the verse
                    drums.note(at(n, 2) + i * beat / 2, 0.1, SNARE if song.style != 'ballad' else STICK, 40 + 12 * i)
            if b == 0 and name in ('verse', 'chorus', 'outro') and song.style != 'lofi':
                drums.note(t0, 0.1, CRASH, 92 if name == 'chorus' else 70)

        # ---- melody
        if melody:
            phrase = melodies[melody]
            peak = max(m for _, _, m in phrase)
            for start, length, m in phrase:
                vel = 74 + 16 * (m - (peak - 12)) / 12 + (6 if start % 4 == 0 else 0)
                lead.note(at(bar, start), length * beat * 0.93, m, vel)
        bar += bars

    end_t = bar * 4 * beat
    final = close_voicing(chord_pcs(song, 0), 64)
    hold = 3.0
    if song.style in ('ballad', 'lofi'):
        keys.cc(end_t - 0.03, 64, 0)
        keys.cc(end_t + 0.05, 64, 127)
    for m in final:
        keys.note(end_t, hold, m, 70)
    lowest = voice(chord_pcs(song, 0), 36)[0]
    bass.note(end_t, hold * 0.8, lowest - 12 if lowest > 43 else lowest, 80)
    parts = [p for p in (keys, lead, pad, bass, drums, extra) if p is not None]
    return parts, end_t, hold


# ---------------------------------------------------------------- mixing

def reverb_ir(seconds: float, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal((2, n)) * np.exp(-t * 6.9 / seconds)
    b, a = signal.butter(1, 5000 / (SR / 2))
    ir = signal.lfilter(b, a, ir, axis=1)
    pre = int(0.022 * SR)
    ir = np.concatenate([np.zeros((2, pre)), ir], axis=1)
    for delay, gain in ((0.011, 0.5), (0.017, 0.4), (0.029, 0.3)):  # early reflections
        i = int(delay * SR)
        ir[0, i] += gain
        ir[1, i + 37] += gain
    return ir / np.sqrt((ir ** 2).sum(axis=1, keepdims=True))


def compress(x: np.ndarray, threshold_db: float, ratio: float, window: float = 0.03) -> np.ndarray:
    """Gentle RMS bus compressor (smoothed gain)."""
    mono = (x ** 2).mean(axis=0)
    k = np.exp(-1 / (window * SR))
    env = np.sqrt(signal.lfilter([1 - k], [1, -k], mono) + 1e-12)
    level = 20 * np.log10(env)
    over = np.maximum(0, level - threshold_db)
    gain_db = -over * (1 - 1 / ratio)
    k2 = np.exp(-1 / (0.08 * SR))
    gain_db = signal.lfilter([1 - k2], [1, -k2], gain_db)
    return x * 10 ** (gain_db / 20)


def limit(x: np.ndarray, ceiling: float = 0.95) -> np.ndarray:
    knee = 0.8 * ceiling
    a = np.abs(x)
    soft = knee + (ceiling - knee) * np.tanh((a - knee) / (ceiling - knee))
    return np.sign(x) * np.where(a < knee, a, soft)


def render(song: Song, sf_bytes: bytes) -> np.ndarray:
    parts, end_t, hold = arrange(song)
    frames = int((end_t + hold + 1.0) * SR)
    dry = np.zeros((2, frames))
    send = np.zeros((2, frames))
    for part in parts:
        stem = part.render(frames, sf_bytes).astype(np.float64)
        dry += stem
        send += stem * part.send
    b, a = signal.butter(2, 250 / (SR / 2), btype='high')  # no low-end mud in the reverb
    send = signal.lfilter(b, a, send, axis=1)
    ir = reverb_ir({'ballad': 2.4, 'lofi': 1.6, 'pop': 1.4, 'synth': 2.8}[song.style], song.seed)
    wet = np.stack([signal.fftconvolve(send[c], ir[c])[:frames] for c in range(2)])
    mix = dry + wet * 0.9
    if song.style == 'lofi':  # tape warmth and a little vinyl
        b, a = signal.butter(2, 5200 / (SR / 2))
        mix = signal.lfilter(b, a, mix, axis=1)
        rng = np.random.default_rng(5)
        crackle = (rng.random(frames) > 0.9996) * rng.standard_normal(frames) * 0.02
        mix += 0.0025 * rng.standard_normal((2, frames)) + crackle
    mix /= np.sqrt((mix ** 2).mean()) / 0.12  # level before the bus
    mix = compress(mix, -20, 2.0)
    mix /= np.sqrt((mix ** 2).mean()) / 0.16  # about -16 dBFS RMS
    fade = int(2.0 * SR)
    mix[:, -fade:] *= np.linspace(1, 0, fade) ** 2
    return limit(mix).astype(np.float32)


def write_wav(path: Path, stereo: np.ndarray) -> None:
    pcm = (np.clip(stereo.T, -1, 1) * 32767).astype('<i2')
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def soundfont() -> bytes:
    if not SF_PATH.exists():
        SF_PATH.parent.mkdir(parents=True, exist_ok=True)
        print('Downloading the GeneralUser GS SoundFont (32 MB)…')
        urllib.request.urlretrieve(SF_URL, SF_PATH)
    return SF_PATH.read_bytes()


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else 'out')
    out.mkdir(parents=True, exist_ok=True)
    only = set(sys.argv[2:])
    sf_bytes = soundfont()
    catalog = []
    for song in SONGS:
        if only and song.slug not in only:
            continue
        audio = render(song, sf_bytes)
        write_wav(out / f'{song.slug}.wav', audio)
        catalog.append({'slug': song.slug, 'title': song.title, 'key': song.key_name, 'bpm': song.bpm,
                        'seconds': round(audio.shape[1] / SR, 1)})
        print(f'{song.title}: {song.key_name}, {song.bpm} bpm, {audio.shape[1] / SR:.1f} s')
    if not only:
        (out / 'catalog.json').write_text(json.dumps(catalog, indent=2))


if __name__ == '__main__':
    main()
