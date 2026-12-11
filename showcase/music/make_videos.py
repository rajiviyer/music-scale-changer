"""
Turn the rendered songs into music videos for the demo page: an animated colour gradient, a live
waveform and the song's title. Also writes a poster image per song and demo/media/catalog.json.

Usage: python make_videos.py <songs_dir> <out_dir>    (needs ffmpeg on PATH and Pillow)
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1280, 720
FONTS = Path('C:/Windows/Fonts')
ARTIST = 'Practice Room Ensemble'

STYLE = {
    'morning-light': {'colors': ['0xff8a5b', '0xffcf6f', '0x7a5cff'], 'wave': 'white@0.55',
                      'blurb': 'A warm piano ballad that rises with the sun.'},
    'city-after-rain': {'colors': ['0x0f2a4a', '0x2c7a9a', '0x8fb3c8'], 'wave': '0xd8ecff@0.5',
                        'blurb': 'Lo-fi keys and soft drums for a slow evening.'},
    'open-road': {'colors': ['0x1d6b4f', '0xe3b14b', '0x7cc47a'], 'wave': 'white@0.55',
                  'blurb': 'Bright guitars and a whistled tune for the journey.'},
    'night-drive': {'colors': ['0x1a0b3d', '0xff3d81', '0x3dd6ff'], 'wave': '0xffd1ec@0.55',
                    'blurb': 'Synth arpeggios and neon bass after dark.'},
}


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / name), size)


def title_overlay(song: dict, path: Path) -> None:
    """Transparent PNG: label, title and details, bottom-left, with a soft shadow."""
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    x, y = 72, 470
    lines = [
        ('ORIGINAL DEMO SONG', font('seguisb.ttf', 22), (255, 255, 255, 210), 0),
        (song['title'], font('segoeuib.ttf', 76), (255, 255, 255, 255), 34),
        (f"{ARTIST}  ·  {song['key']}  ·  {round(song['bpm'])} BPM", font('segoeui.ttf', 28), (255, 255, 255, 225), 128),
    ]
    shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow)
    for text, f, _, dy in lines:
        sdraw.text((x + 2, y + dy + 3), text, font=f, fill=(0, 0, 0, 150))
    shadow = shadow.filter(ImageFilter.GaussianBlur(6))
    img = Image.alpha_composite(shadow, img)
    draw = ImageDraw.Draw(img)
    for text, f, fill, dy in lines:
        draw.text((x, y + dy), text, font=f, fill=fill)
    img.save(path)


def render_video(song: dict, wav: Path, overlay: Path, out: Path) -> None:
    style = STYLE[song['slug']]
    c0, c1, c2 = style['colors']
    dur = song['seconds']
    graph = (
        f"gradients=s={W}x{H}:c0={c0}:c1={c1}:c2={c2}:nb_colors=3:speed=0.006:type=radial:r=30:d={dur},"
        f"format=yuv420p,vignette=PI/5[bg];"
        f"[0:a]showwaves=s={W}x200:mode=cline:rate=30:colors={style['wave']}:scale=sqrt:draw=full,format=rgba[wave];"
        f"[bg][wave]overlay=0:250[bgw];"
        f"[bgw][1:v]overlay=0:0,fade=t=in:d=0.8,fade=t=out:st={dur - 1.2}:d=1.2,format=yuv420p[v]"
    )
    subprocess.run([
        'ffmpeg', '-v', 'error', '-y', '-i', str(wav), '-loop', '1', '-i', str(overlay),
        '-filter_complex', graph, '-map', '[v]', '-map', '0:a', '-t', str(dur),
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '21', '-r', '30',
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', str(out),
    ], check=True)


def poster(video: Path, out: Path, at: float) -> None:
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(at), '-i', str(video), '-frames:v', '1',
                    '-q:v', '3', str(out)], check=True)


def main() -> None:
    songs_dir = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((songs_dir / 'catalog.json').read_text())
    for song in catalog:
        slug = song['slug']
        overlay = songs_dir / f'{slug}-title.png'
        title_overlay(song, overlay)
        video = out_dir / f'{slug}.mp4'
        render_video(song, songs_dir / f'{slug}.wav', overlay, video)
        poster(video, out_dir / f'{slug}.jpg', min(20.0, song['seconds'] / 2))
        song.update({'artist': ARTIST, 'blurb': STYLE[slug]['blurb'], 'video': f'media/{slug}.mp4',
                     'poster': f'media/{slug}.jpg'})
        print(f"{song['title']}: {video}")
    (out_dir / 'catalog.json').write_text(json.dumps(catalog, indent=2))


if __name__ == '__main__':
    main()
