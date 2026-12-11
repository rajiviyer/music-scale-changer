"""
Voice the narration with Piper (offline). One WAV per scene plus sentence timings for captions.

Usage: python voice.py <narration.json> <voice.onnx> <out_dir>
Writes <out_dir>/<scene>.wav and <out_dir>/timings.json ({scene: {seconds, lines: [[start, end, text]]}}).
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np
from piper import PiperVoice, SynthesisConfig

GAP = 0.32  # pause between sentences, seconds
LEAD = 0.4  # silence before the first sentence


def main() -> None:
    scenes = json.loads(Path(sys.argv[1]).read_text(encoding='utf8'))
    voice = PiperVoice.load(sys.argv[2])
    out = Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    rate = voice.config.sample_rate
    config = SynthesisConfig(length_scale=1.0, noise_scale=0.6, noise_w_scale=0.75)
    timings = {}
    for scene in scenes:
        parts = [np.zeros(int(LEAD * rate), dtype=np.int16)]
        t = LEAD
        lines = []
        for text in scene['lines']:
            audio = np.concatenate([chunk.audio_int16_array for chunk in voice.synthesize(text, config)])
            lines.append([round(t, 3), round(t + len(audio) / rate, 3), text])
            parts += [audio, np.zeros(int(GAP * rate), dtype=np.int16)]
            t += len(audio) / rate + GAP
        pcm = np.concatenate(parts)
        with wave.open(str(out / f"{scene['id']}.wav"), 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(pcm.tobytes())
        timings[scene['id']] = {'seconds': round(len(pcm) / rate, 3), 'lines': lines}
        print(f"{scene['id']}: {len(pcm) / rate:.1f} s")
    (out / 'timings.json').write_text(json.dumps(timings, indent=2), encoding='utf8')


if __name__ == '__main__':
    main()
