"""
Edit the showcase video from the recorded scenes, the voice-over and the demo songs.

Inputs (showcase/build): rec/ (record.ts), voice/ (voice.py), songs/ (compose.py), voices not needed.
Output: showcase/build/out/music-scale-changer-showcase.mp4, .srt captions and a thumbnail.

Usage: python compose.py [--audio-only]   (from anywhere; needs ffmpeg with rubberband, Pillow, numpy)

The parts are joined with dissolves; scenes filmed back to back stay one continuous shot, and the
music crossfades between parts and dips gently under the voice.
"""
from __future__ import annotations

import json
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / 'showcase' / 'build'
REC = BUILD / 'rec'
GFX = BUILD / 'gfx'
SEG = BUILD / 'segments'
OUT = BUILD / 'out'
ICON = ROOT / 'public' / 'icons' / 'icon-128.png'
FONTS = Path('C:/Windows/Fonts')
W, H, FPS = 1920, 1080, 30
SR = 48000

# Browser window geometry (the page was recorded at 1760x890, the popup at 380x600).
WIN_X, WIN_Y, WIN_W, WIN_H = 80, 50, 1760, 980
CONTENT_Y = WIN_Y + 90
POPUP_X, POPUP_Y = WIN_X + WIN_W - 380 - 14, CONTENT_Y + 2

ORDER = ['hook', 'title', 'audience', 'live', 'memory', 'detect', 'download', 'fast', 'recap', 'cta']
LOWER_THIRDS = {
    'live': 'Same speed. New key.',
    'memory': 'Fine-tune in cents  ·  Remembered per song',
    'detect': 'Finds the key for you',
    'download': 'Works on your own pages  ·  Save your practice version',
}

INK = (238, 240, 246)
MUTED = (154, 161, 180)
VIOLET = (124, 92, 255)


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / name), size)


def run(args: list[str]) -> None:
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


# ---------------------------------------------------------------- graphics

def background() -> Image.Image:
    y, x = np.mgrid[0:H, 0:W]
    glow1 = np.exp(-(((x - 1500) / 900) ** 2 + ((y + 100) / 650) ** 2))
    glow2 = np.exp(-(((x - 200) / 800) ** 2 + ((y - 1200) / 600) ** 2))
    base = np.array([11, 13, 18], float)
    img = base + glow1[..., None] * np.array([70, 50, 170]) * 0.55 + glow2[..., None] * np.array([20, 120, 110]) * 0.35
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).convert('RGBA')


def shadow(size: tuple[int, int], radius: int, blur: int = 28, alpha: int = 150, pad: int = 60) -> Image.Image:
    img = Image.new('RGBA', (size[0] + 2 * pad, size[1] + 2 * pad), (0, 0, 0, 0))
    ImageDraw.Draw(img).rounded_rectangle([pad, pad + 10, pad + size[0], pad + size[1] + 10], radius, fill=(0, 0, 0, alpha))
    return img.filter(ImageFilter.GaussianBlur(blur))


def icon(size: int) -> Image.Image:
    return Image.open(ICON).convert('RGBA').resize((size, size), Image.LANCZOS)


def browser_frame() -> Image.Image:
    """Window chrome over a transparent content area (page video goes underneath)."""
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    sh = shadow((WIN_W, WIN_H), 14, 40, 170)
    img.alpha_composite(sh, (WIN_X - 60, WIN_Y - 60))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([WIN_X, WIN_Y, WIN_X + WIN_W, WIN_Y + 90 + 20], 14, fill=(32, 33, 36))
    d.rectangle([WIN_X, WIN_Y + 44, WIN_X + WIN_W, WIN_Y + 90], fill=(53, 54, 58))
    # tab
    d.rounded_rectangle([WIN_X + 90, WIN_Y + 8, WIN_X + 400, WIN_Y + 52], 10, fill=(53, 54, 58))
    d.rounded_rectangle([WIN_X + 104, WIN_Y + 18, WIN_X + 122, WIN_Y + 36], 4, fill=(20, 184, 166))
    d.text((WIN_X + 132, WIN_Y + 16), 'Practice Room — Song library', font=font('segoeui.ttf', 15), fill=INK)
    d.text((WIN_X + 376, WIN_Y + 14), '×', font=font('segoeui.ttf', 17), fill=MUTED)
    for i, c in enumerate([(255, 95, 87), (254, 188, 46), (40, 200, 64)]):
        d.ellipse([WIN_X + 20 + i * 22, WIN_Y + 18, WIN_X + 32 + i * 22, WIN_Y + 30], fill=c)
    # toolbar
    ty = WIN_Y + 67
    for i, glyph in enumerate(['←', '→', '⟳']):
        d.text((WIN_X + 22 + i * 38, ty - 14), glyph, font=font('seguisym.ttf', 20), fill=(200, 203, 210))
    d.rounded_rectangle([WIN_X + 140, ty - 16, WIN_X + WIN_W - 140, ty + 16], 16, fill=(32, 33, 36))
    d.text((WIN_X + 166, ty - 11), 'localhost:5180', font=font('segoeui.ttf', 16), fill=INK)
    # extension icon (highlighted: its popup is open) and puzzle icon
    ex = WIN_X + WIN_W - 112
    d.rounded_rectangle([ex - 8, ty - 16, ex + 30, ty + 16], 8, fill=(80, 82, 90))
    img.alpha_composite(icon(22), (ex, ty - 11))
    for k in range(3):
        d.ellipse([ex + 56, ty - 9 + k * 7, ex + 60, ty - 5 + k * 7], fill=(200, 203, 210))
    # content hole (transparent) with rounded bottom corners
    hole = Image.new('L', (W, H), 0)
    ImageDraw.Draw(hole).rounded_rectangle([WIN_X, CONTENT_Y, WIN_X + WIN_W, WIN_Y + WIN_H], 14, fill=255)
    ImageDraw.Draw(hole).rectangle([WIN_X, CONTENT_Y, WIN_X + WIN_W, CONTENT_Y + 20], fill=255)
    alpha = np.array(img.getchannel('A'))
    alpha[np.array(hole) > 0] = 0
    img.putalpha(Image.fromarray(alpha))
    # outside-of-window corners of the content area: keep the page rounded by masking with background
    return img


def content_mask() -> Image.Image:
    """Alpha mask that rounds the page's bottom corners."""
    m = Image.new('L', (WIN_W, 890), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, -20, WIN_W, 890], 14, fill=255)
    return m


def popup_mask(w: int, h: int, r: int) -> Image.Image:
    m = Image.new('L', (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w - 1, h - 1], r, fill=255)
    return m


def lower_third(text: str) -> Image.Image:
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    f = font('seguisb.ttf', 34)
    d = ImageDraw.Draw(img)
    tw = d.textlength(text, font=f)
    x, y = 150, 905
    d.rounded_rectangle([x - 28, y - 18, x + tw + 28, y + 60], 16, fill=(22, 24, 34, 250), outline=(60, 64, 84, 255), width=2)
    d.rounded_rectangle([x - 28, y - 18, x - 20, y + 60], 4, fill=VIOLET)
    d.text((x, y - 2), text, font=f, fill=INK)
    return img


def text_block(lines: list[tuple[str, str, int, tuple]], x: int, y: int, gap: int = 14) -> Image.Image:
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for text, face, size, color in lines:
        d.text((x, y), text, font=font(face, size), fill=color)
        y += int(size * 1.25) + gap
    return img


def card_title() -> Image.Image:
    img = background()
    img.alpha_composite(shadow((220, 220), 48, 30, 160), (W // 2 - 110 - 60, 230 - 60))
    img.alpha_composite(icon(220), (W // 2 - 110, 230))
    d = ImageDraw.Draw(img)
    for text, f, y, color in [('Music Scale Changer', font('segoeuib.ttf', 92), 500, INK),
                              ('Change the key of any song, live', font('segoeui.ttf', 44), 630, MUTED),
                              ('Chrome extension', font('seguisb.ttf', 26), 720, (180, 165, 255))]:
        tw = d.textlength(text, font=f)
        d.text(((W - tw) / 2, y), text, font=f, fill=color)
    return img


AUDIENCE = [('Singers', 'Put any song in your vocal range'),
            ('Guitar & piano players', 'Play along in a key you know'),
            ('Teachers & students', 'Practise by ear, at the same tempo'),
            ('Choirs & bands', 'Rehearse in the key you perform'),
            ('Karaoke fans', 'Sing every song comfortably')]


def card_audience(shown: int) -> Image.Image:
    img = background()
    d = ImageDraw.Draw(img)
    d.text((150, 120), 'Who it’s for', font=font('segoeuib.ttf', 72), fill=INK)
    for i, (who, what) in enumerate(AUDIENCE):
        y = 280 + i * 140
        on = i < shown
        fill = (28, 31, 44, 255) if on else (20, 22, 30, 255)
        d.rounded_rectangle([150, y, 1770, y + 112], 20, fill=fill, outline=(60, 50, 120) if on else (32, 35, 48), width=2)
        d.ellipse([186, y + 34, 230, y + 78], fill=VIOLET if on else (45, 48, 62))
        d.text((262, y + 18), who, font=font('segoeuib.ttf', 40), fill=INK if on else (80, 85, 100))
        d.text((262 + d.textlength(who, font=font('segoeuib.ttf', 40)) + 28, y + 30), what,
               font=font('segoeui.ttf', 30), fill=MUTED if on else (60, 64, 78))
    return img


RECAP = [('Live key change', 'Up or down, same tempo'), ('Key detection', 'Finds the key, sets the shift'),
         ('MP3 and MP4', 'Save your practice version'), ('YouTube and your pages', 'All inside Chrome')]


def card_recap(shown: int) -> Image.Image:
    img = background()
    d = ImageDraw.Draw(img)
    for i, (title, sub) in enumerate(RECAP):
        x = 150 + i * 420
        on = i < shown
        d.rounded_rectangle([x, 330, x + 380, 730], 28, fill=(28, 31, 44) if on else (18, 20, 28),
                            outline=(90, 70, 200) if on else (30, 33, 45), width=3)
        d.ellipse([x + 150, 390, x + 230, 470], fill=VIOLET if on else (40, 43, 56))
        d.text((x + 175, 398), str(i + 1), font=font('segoeuib.ttf', 46), fill=INK if on else (70, 74, 88))
        f = font('segoeuib.ttf', 36)
        for j, line in enumerate(wrap(d, title, f, 330)):
            tw = d.textlength(line, font=f)
            d.text((x + 190 - tw / 2, 510 + j * 46), line, font=f, fill=INK if on else (70, 74, 88))
        f2 = font('segoeui.ttf', 26)
        for j, line in enumerate(wrap(d, sub, f2, 320)):
            tw = d.textlength(line, font=f2)
            d.text((x + 190 - tw / 2, 620 + j * 34), line, font=f2, fill=MUTED if on else (55, 58, 72))
    return img


def wrap(d: ImageDraw.ImageDraw, text: str, f: ImageFont.FreeTypeFont, width: int) -> list[str]:
    words, lines, cur = text.split(), [], ''
    for w in words:
        test = f'{cur} {w}'.strip()
        if d.textlength(test, font=f) <= width:
            cur = test
        else:
            lines.append(cur)
            cur = w
    return lines + [cur]


def card_cta() -> Image.Image:
    img = background()
    d = ImageDraw.Draw(img)
    img.alpha_composite(icon(120), (150, 150))
    d.text((300, 160), 'Music Scale Changer', font=font('segoeuib.ttf', 64), fill=INK)
    d.text((300, 245), 'Free Chrome extension', font=font('segoeui.ttf', 32), fill=MUTED)
    d.rounded_rectangle([150, 380, 900, 500], 24, fill=VIOLET)
    d.text((200, 410), 'Get it: link in the description', font=font('segoeuib.ttf', 44), fill=(255, 255, 255))
    d.text((150, 560), 'Use it with music you own or have permission to use.', font=font('segoeui.ttf', 32), fill=MUTED)
    d.rounded_rectangle([150, 640, 960, 712], 18, fill=(28, 31, 44), outline=(60, 50, 120), width=2)
    d.text((180, 654), 'Companion app: Windows now  ·  Mac & Linux coming soon', font=font('seguisb.ttf', 30), fill=INK)
    # space on the right is left for YouTube's end-screen elements (subscribe, video card)
    d.rounded_rectangle([1150, 300, 1770, 780], 28, outline=(40, 44, 60), width=2)
    return img


def install_panel() -> Image.Image:
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.text((140, 150), 'Fast mode', font=font('segoeuib.ttf', 76), fill=INK)
    d.text((140, 260), 'Optional companion app  ·  Windows now, Mac & Linux coming soon', font=font('segoeui.ttf', 36), fill=MUTED)
    x, y = 140, 380
    d.rounded_rectangle([x, y, x + 900, y + 400], 20, fill=(24, 26, 34), outline=(48, 52, 68), width=2)
    d.rectangle([x + 2, y + 2, x + 898, y + 60], fill=(34, 36, 46))
    d.text((x + 28, y + 14), 'MusicScaleChanger-Companion', font=font('seguisb.ttf', 24), fill=INK)
    rows = [('bin', 'Folder'), ('Install.cmd', 'Windows Command Script'), ('Uninstall.cmd', 'Windows Command Script'),
            ('msc-helper.exe', 'Application'), ('README.txt', 'Text Document')]
    for i, (name, kind) in enumerate(rows):
        ry = y + 80 + i * 60
        if name == 'Install.cmd':
            d.rounded_rectangle([x + 16, ry - 6, x + 884, ry + 46], 10, fill=(60, 48, 140))
        d.text((x + 40, ry), name, font=font('segoeui.ttf', 28), fill=INK)
        d.text((x + 520, ry + 4), kind, font=font('segoeui.ttf', 22), fill=MUTED)
    d.text((140, 820), 'Double-click Install.cmd once.', font=font('seguisb.ttf', 34), fill=INK)
    d.text((140, 870), 'Chrome then starts it automatically.', font=font('segoeui.ttf', 30), fill=MUTED)
    return img


def hook_text(lines: list[tuple[str, int, tuple]]) -> Image.Image:
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    y = 380
    for text, size, color in lines:
        d.text((140, y), text, font=font('segoeuib.ttf', size), fill=color)
        y += int(size * 1.3)
    return img


def player_frame(title: str) -> Image.Image:
    img = background()
    x, y, w, h = 240, 110, 1440, 860
    img.alpha_composite(shadow((w, h), 14, 40, 170), (x - 60, y - 60))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([x, y, x + w, y + h], 14, fill=(24, 24, 28))
    d.text((x + 24, y + 14), f'{title} — Media Player', font=font('segoeui.ttf', 20), fill=INK)
    d.rectangle([x, y + 50, x + w, y + 50 + 810], fill=(0, 0, 0))
    return img


def build_graphics() -> None:
    GFX.mkdir(parents=True, exist_ok=True)
    background().save(GFX / 'bg.png')
    browser_frame().save(GFX / 'browser.png')
    content_mask().save(GFX / 'content-mask.png')
    popup_mask(380, 600, 10).save(GFX / 'popup-mask.png')
    popup_mask(551, 870, 14).save(GFX / 'popup-zoom-mask.png')
    shadow((380, 600), 10, 26, 170).save(GFX / 'popup-shadow.png')
    shadow((551, 870), 14, 34, 190).save(GFX / 'popup-zoom-shadow.png')
    for sid, text in LOWER_THIRDS.items():
        lower_third(text).save(GFX / f'lt-{sid}.png')
    card_title().save(GFX / 'card-title.png')
    for n in range(6):
        card_audience(n).save(GFX / f'card-audience-{n}.png')
    for n in range(5):
        card_recap(n).save(GFX / f'card-recap-{n}.png')
    card_cta().save(GFX / 'card-cta.png')
    install_panel().save(GFX / 'install.png')
    hook_text([('Too high to sing?', 96, INK)]).save(GFX / 'hook-1.png')
    hook_text([('Too high to sing?', 96, INK), ('Change the key,', 96, (180, 165, 255)), ('right while it plays.', 96, (180, 165, 255))]).save(GFX / 'hook-2.png')
    player_frame('Night_Drive_-2st.mp4').save(GFX / 'player.png')




# ---------------------------------------------------------------- clips (video)
#
# The edit is a list of clips joined by dissolves of XF seconds. Scenes that were filmed back to
# back (live → memory → detect → download) form one continuous clip with no cut at all.

XF = 0.7  # dissolve between clips, seconds
ENC = ['-r', str(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p']


def frames_video(name: str, start: float, end: float, out: Path) -> None:
    frames = json.loads((REC / name / 'frames.json').read_text())
    lines = []
    prev = None
    for f in frames:
        if f['t'] <= start:
            prev = f
            continue
        if f['t'] >= end:
            break
        if prev is None:
            prev = f
        lines.append((prev['file'], f['t'] - max(prev['t'], start)))
        prev = f
    lines.append((prev['file'], end - max(prev['t'], start)))
    lst = REC / name / f'list-{out.stem}.txt'
    body = ''.join(f"file '{fn}'\nduration {max(d, 0.001):.4f}\n" for fn, d in lines)
    body += f"file '{lines[-1][0]}'\n"
    lst.write_text(body)
    run(['-f', 'concat', '-safe', '0', '-i', str(lst), '-vf', f'fps={FPS},format=yuv420p', '-t', f'{end - start:.3f}',
         '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', str(out)])


def add_overlays(graph: str, last: str, overlays: list[tuple[Path, float, float]], index: int, inputs: list[str]) -> tuple[str, str]:
    """Full-frame PNG overlays shown from start to end (seconds), with soft alpha fades."""
    for i, (png, start, end) in enumerate(overlays):
        inputs += ['-loop', '1', '-i', str(png)]
        n = index + i
        graph += (f';[{n}:v]format=rgba,fade=t=in:st={start:.3f}:d=0.45:alpha=1,'
                  f'fade=t=out:st={max(start, end - 0.45):.3f}:d=0.45:alpha=1[o{i}];[{last}][o{i}]overlay=0:0[v{i + 1}]')
        last = f'v{i + 1}'
    return graph, last


def clip_browser(dur: float, page: Path, popup: Path, out: Path, overlays: list[tuple[Path, float, float]]) -> None:
    inputs = ['-loop', '1', '-i', str(GFX / 'bg.png'), '-i', str(page), '-loop', '1', '-i', str(GFX / 'content-mask.png'),
              '-loop', '1', '-i', str(GFX / 'browser.png'), '-i', str(popup), '-loop', '1', '-i', str(GFX / 'popup-mask.png'),
              '-loop', '1', '-i', str(GFX / 'popup-shadow.png')]
    graph = ('[2:v]format=gray[cm];[1:v][cm]alphamerge[pg];'
             f'[0:v][pg]overlay={WIN_X}:{CONTENT_Y}[a];[a][3:v]overlay=0:0[b];'
             '[5:v]format=gray[pm];[4:v][pm]alphamerge[pp];'
             f'[b][6:v]overlay={POPUP_X - 60}:{POPUP_Y - 60}[c];[c][pp]overlay={POPUP_X}:{POPUP_Y}[v0]')
    graph, last = add_overlays(graph, 'v0', overlays, 7, inputs)
    run([*inputs, '-filter_complex', f'{graph};[{last}]format=yuv420p[v]', '-map', '[v]', '-t', f'{dur:.3f}', *ENC, str(out)])


def clip_zoom(dur: float, page: Path, popup: Path, out: Path, overlays: list[tuple[Path, float, float]]) -> None:
    inputs = ['-i', str(page), '-i', str(popup), '-loop', '1', '-i', str(GFX / 'popup-zoom-mask.png'),
              '-loop', '1', '-i', str(GFX / 'popup-zoom-shadow.png')]
    px, py = 1240, 105
    graph = ('[0:v]scale=1920:971,gblur=sigma=22,eq=brightness=-0.32:saturation=0.8,pad=1920:1080:0:54:color=0x0b0d12[bgv];'
             '[1:v]scale=551:870:flags=lanczos[pz];[2:v]format=gray[m];[pz][m]alphamerge[pp];'
             f'[bgv][3:v]overlay={px - 60}:{py - 60}[a];[a][pp]overlay={px}:{py}[v0]')
    graph, last = add_overlays(graph, 'v0', overlays, 4, inputs)
    run([*inputs, '-filter_complex', f'{graph};[{last}]format=yuv420p[v]', '-map', '[v]', '-t', f'{dur:.3f}', *ENC, str(out)])


def clip_stills(stills: list[tuple[Path, float]], dur: float, out: Path) -> None:
    """A sequence of full-frame images with soft crossfades between them."""
    inputs, graph = [], ''
    for png, length in stills:
        inputs += ['-loop', '1', '-t', f'{length + 0.6:.3f}', '-i', str(png)]
    for i in range(len(stills)):
        graph += f'[{i}:v]format=yuv420p,fps={FPS},settb=AVTB[s{i}];'
    last, t = 's0', stills[0][1]
    for i in range(1, len(stills)):
        graph += f'[{last}][s{i}]xfade=transition=fade:duration=0.4:offset={t - 0.4:.3f}[x{i}];'
        last = f'x{i}'
        t += stills[i][1] - 0.4
    graph += f'[{last}]format=yuv420p[v]'
    run([*inputs, '-filter_complex', graph, '-map', '[v]', '-t', f'{dur:.3f}', *ENC, str(out)])


def clip_player(dur: float, clip: Path, clip_start: float, out: Path) -> None:
    run(['-loop', '1', '-i', str(GFX / 'player.png'), '-ss', f'{clip_start:.3f}', '-i', str(clip),
         '-filter_complex', '[1:v]fps=30,scale=1440:810[c];[0:v][c]overlay=240:160,format=yuv420p[v]',
         '-map', '[v]', '-t', f'{dur:.3f}', *ENC, str(out)])


def join_clips(clips: list[tuple[Path, float]], out: Path) -> None:
    """Dissolve every clip into the next; fade up from black at the start and down at the end."""
    inputs, graph = [], ''
    for i, (path, _) in enumerate(clips):
        inputs += ['-i', str(path)]
        graph += f'[{i}:v]fps={FPS},settb=AVTB,format=yuv420p[c{i}];'
    last, t = 'c0', clips[0][1]
    for i in range(1, len(clips)):
        graph += f'[{last}][c{i}]xfade=transition=fade:duration={XF}:offset={t - XF:.3f}[j{i}];'
        last = f'j{i}'
        t += clips[i][1] - XF
    graph += f'[{last}]fade=t=in:d=0.6,fade=t=out:st={t - 1.2:.3f}:d=1.2,format=yuv420p[v]'
    run([*inputs, '-filter_complex', graph, '-map', '[v]', '-t', f'{t:.3f}', *ENC, str(out)])


# ---------------------------------------------------------------- audio

def read_audio(path: Path, start: float = 0.0, length: float | None = None) -> np.ndarray:
    """Any audio → float32 stereo at SR (via ffmpeg)."""
    cut = ['-ss', f'{start:.3f}'] + (['-t', f'{length:.3f}'] if length else [])
    raw = subprocess.run(['ffmpeg', '-v', 'error', *cut, '-i', str(path), '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T.copy()


def shifted(song: Path, start: float, length: float, semitones: float) -> np.ndarray:
    """A piece of a song, pitch-shifted (tempo kept) with rubberband."""
    ratio = 2 ** (semitones / 12)
    af = f'rubberband=pitch={ratio:.6f}:transients=crisp:formant=shifted' if abs(semitones) > 1e-3 else 'anull'
    lead = min(start, 0.5)  # give the shifter some context, then trim it off
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-ss', f'{start - lead:.3f}', '-t', f'{length + lead + 0.3:.3f}', '-i', str(song),
                          '-af', af, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'], check=True, capture_output=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T
    a = int(lead * SR)
    return x[:, a:a + int(length * SR)].copy()


def place(track: np.ndarray, x: np.ndarray, at: float, gain: float = 1.0, fade_in: float = 0.02, fade_out: float = 0.02) -> None:
    """Add x at `at` seconds with equal-power fades (so overlapping pieces crossfade smoothly)."""
    i = int(round(at * SR))
    if i < 0:
        x, i = x[:, -i:], 0
    n = min(x.shape[1], track.shape[1] - i)
    if n <= 0:
        return
    x = x[:, :n] * gain
    for length, rising in ((fade_in, True), (fade_out, False)):
        f = min(int(length * SR), n)
        if f:
            ramp = np.sin(np.linspace(0, np.pi / 2, f)) if rising else np.cos(np.linspace(0, np.pi / 2, f))
            if rising:
                x[:, :f] *= ramp
            else:
                x[:, -f:] *= ramp
    track[:, i:i + n] += x


def music_runs(start: float, end: float, samples: list[dict]) -> list[list]:
    """Continuous runs [offset, length, song, media time, semitones] between two recording times."""
    runs: list[list] = []
    for s in samples:
        if not (start <= s['t'] <= end) or s['paused']:
            continue
        st = s['semitones'] + s['cents'] / 100
        off = s['t'] - start
        if runs:
            r = runs[-1]
            contiguous = r[2] == s['src'] and abs(r[3] + (off - r[0]) - s['time']) < 0.35
            if contiguous and abs(r[4] - st) < 1e-6:
                r[1] = off - r[0] + 0.1
                continue
            if contiguous and r[1] < 0.15:  # a stale pitch reading at a song switch: not a real change
                r[4] = st
                r[1] = off - r[0] + 0.1
                continue
        runs.append([off, 0.1, s['src'], s['time'], st])
    for a, b in zip(runs, runs[1:]):  # close the 100 ms sampling gaps
        if b[0] - (a[0] + a[1]) < 0.3:
            a[1] = b[0] - a[0]
    if runs:
        runs[-1][1] = end - start - runs[-1][0]
    return runs


def render_runs(runs: list[list], length: float, songs: Path) -> np.ndarray:
    """The music of one clip at unity gain; pitch changes crossfade over 50 ms."""
    out = np.zeros((2, int(length * SR) + SR), np.float32)
    for i, (off, dur, src, media, st) in enumerate(runs):
        nxt = runs[i + 1] if i + 1 < len(runs) else None
        joined_next = nxt is not None and abs(nxt[0] - (off + dur)) < 1e-3
        joined_prev = i > 0 and abs(runs[i - 1][0] + runs[i - 1][1] - off) < 1e-3
        tail = 0.05 if joined_next else 0.0
        piece = shifted(songs / src.replace('.mp4', '.wav'), media, dur + tail, st)
        place(out, piece, off, 1.0, 0.05 if joined_prev else 0.15, 0.05 if joined_next else 0.25)
    return out[:, :int(length * SR)]


def smooth(x: np.ndarray, seconds: float) -> np.ndarray:
    """Centred moving average (cumulative sum: fast on long signals)."""
    k = max(1, int(seconds * SR))
    c = np.concatenate([[0.0], np.cumsum(np.pad(x.astype(np.float64), (k // 2, k - k // 2), mode='edge'))])
    return (c[k:k + len(x)] - c[:len(x)]).astype(np.float32) / k


# ---------------------------------------------------------------- main

def main() -> None:
    for d in (GFX, SEG, OUT):
        d.mkdir(parents=True, exist_ok=True)
    audio_only = '--audio-only' in sys.argv  # reuse the rendered picture, rebuild the sound
    if not audio_only:
        build_graphics()
    timings = json.loads((BUILD / 'voice' / 'timings.json').read_text(encoding='utf8'))
    events = json.loads((REC / 'events.json').read_text())
    rec = {s['id']: s for s in events['scenes']}
    songs = BUILD / 'songs'
    lines = {sid: [l[0] for l in timings[sid]['lines']] for sid in ORDER}

    dur = {sid: (rec[sid]['end'] - rec[sid]['start']) if sid in rec else timings[sid]['seconds'] + 1.1 for sid in ORDER}
    dur['title'] += 0.6
    dur['cta'] += 1.2
    cut = lines['download'][3] - 0.2  # the saved video takes over at "And here it is"
    continuous = ['live', 'memory', 'detect', 'download']
    browser_len = rec['download']['start'] + cut - rec['live']['start']

    # Clips: (name, length, recording window or None); scenes: (scene, clip, offset in clip)
    clips = [('hook', dur['hook']), ('title', dur['title']), ('audience', dur['audience']), ('browser', browser_len),
             ('player', dur['download'] - cut), ('fast', dur['fast']), ('recap', dur['recap']), ('cta', dur['cta'])]
    scene_at = {'hook': ('hook', 0.0), 'title': ('title', 0.0), 'audience': ('audience', 0.0),
                **{sid: ('browser', rec[sid]['start'] - rec['live']['start']) for sid in continuous},
                'fast': ('fast', 0.0), 'recap': ('recap', 0.0), 'cta': ('cta', 0.0)}
    clip_start, t = {}, 0.0
    for name, length in clips:
        clip_start[name] = t
        t += length - XF
    total = t + XF
    start = {sid: clip_start[c] + off for sid, (c, off) in scene_at.items()}

    # ---- video
    paths = []
    for name, length in clips:
        out = SEG / f'{name}.mp4'
        paths.append((out, length))
        print('clip', name, f'{length:.1f} s')
        if audio_only:
            continue
        if name == 'title':
            clip_stills([(GFX / 'card-title.png', length)], length, out)
        elif name == 'audience':
            l = lines['audience']
            stills = [(GFX / 'card-audience-0.png', l[0] + 0.2 + 0.4)]
            bounds = l[1:] + [length]
            for n in range(1, 6):
                stills.append((GFX / f'card-audience-{n}.png', bounds[n - 1] - (l[n - 1] + 0.2) + 0.4))
            clip_stills(stills, length, out)
        elif name == 'recap':
            pts = [0.3, 1.3, 2.5, lines['recap'][1]]  # "Live key changes. Automatic key detection. MP3 and MP4 downloads. On YouTube…"
            stills = [(GFX / 'card-recap-0.png', pts[0] + 0.4)]
            edges = pts[1:] + [length]
            for n in range(1, 5):
                stills.append((GFX / f'card-recap-{n}.png', edges[n - 1] - pts[n - 1] + 0.4))
            clip_stills(stills, length, out)
        elif name == 'cta':
            clip_stills([(GFX / 'card-cta.png', length)], length, out)
        elif name == 'player':
            pass  # needs the media time from the audio plan below
        else:
            a = rec['hook' if name == 'hook' else 'fast' if name == 'fast' else 'live']['start']
            page, popup = SEG / f'{name}-page.mp4', SEG / f'{name}-popup.mp4'
            frames_video('page', a, a + length, page)
            frames_video('popup', a, a + length, popup)
            if name == 'hook':
                clip_zoom(length, page, popup, out, [(GFX / 'hook-1.png', 0.4, lines['hook'][1]), (GFX / 'hook-2.png', lines['hook'][1], length + 1)])
            elif name == 'fast':
                clip_zoom(length, page, popup, out, [(GFX / 'install.png', XF, length + 1)])
            else:
                overlays = []
                for sid in continuous:
                    off = scene_at[sid][1]
                    end = off + dur[sid] - 0.5 if sid != 'download' else off + cut - XF - 0.2
                    overlays.append((GFX / f'lt-{sid}.png', off + 1.0, end))
                clip_browser(length, page, popup, out, overlays)

    # ---- music plan per clip (unity gain), then gains and crossfades
    music = np.zeros((2, int((total + 2) * SR)), np.float32)
    gain_curve = np.zeros(music.shape[1], np.float32)
    runs_hook = music_runs(rec['hook']['start'], rec['hook']['end'], events['samples'])
    runs_browser = music_runs(rec['live']['start'], rec['live']['start'] + browser_len, events['samples'])
    # The saved video continues the song exactly where the page was when it takes over.
    last = runs_browser[-1]
    player_media = last[3] + (browser_len - XF - last[0])
    if not audio_only:
        clip_player(dur['download'] - cut, REC / 'download.mp4', player_media, SEG / 'player.mp4')
    runs_fast = music_runs(rec['fast']['start'], rec['fast']['end'], events['samples'])
    fast_media = player_media + (dur['download'] - cut) - XF  # carry on from the saved video
    shift = fast_media - runs_fast[0][3]
    for r in runs_fast:
        if r[2] == runs_fast[0][2]:
            r[3] += shift

    def put(clip: str, audio: np.ndarray, gain: float, fade_in: float = XF, fade_out: float = XF) -> None:
        place(music, audio, clip_start[clip], gain, fade_in, fade_out)

    put('hook', render_runs(runs_hook, dur['hook'], songs), 1.0, 0.8)
    put('browser', render_runs(runs_browser, browser_len, songs), 1.0)
    put('player', read_audio(REC / 'download.mp4', player_media, dur['download'] - cut), 1.0)
    put('fast', render_runs(runs_fast, dur['fast'], songs), 1.0)
    bed = read_audio(songs / 'open-road.wav')
    verse, chorus = 4 * 4 * 60 / 108, 12 * 4 * 60 / 108  # bar times in Open Road
    a = int(verse * SR)
    put('title', bed[:, a:a + int((dur['title'] + dur['audience'] - XF) * SR)], 1.0, XF, XF)
    a = int(chorus * SR)
    put('recap', bed[:, a:a + int((dur['recap'] + dur['cta'] - XF) * SR)], 1.0, XF, 2.5)

    # music level per scene, changing smoothly
    level = {'hook': 0.36, 'title': 0.24, 'audience': 0.2, 'live': 0.4, 'memory': 0.3, 'detect': 0.28,
             'download': 0.26, 'fast': 0.22, 'recap': 0.22, 'cta': 0.24}
    for sid in ORDER:
        a = int(start[sid] * SR)
        gain_curve[a:] = level[sid]
    gain_curve = smooth(gain_curve, 1.2)

    # ---- voice, and the music dips gently under it
    voice = np.zeros_like(music)
    srt = []
    for sid in ORDER:
        place(voice, read_audio(BUILD / 'voice' / f'{sid}.wav'), start[sid], 1.0, 0.005, 0.005)
        for a, b, text in timings[sid]['lines']:
            srt.append((start[sid] + a, start[sid] + b, text))
    talking = np.zeros(music.shape[1], np.float32)
    for a, b, _ in srt:
        talking[int((a - 0.15) * SR):int((b + 0.2) * SR)] = 1
    duck = 1 - 0.3 * smooth(talking, 0.5)
    mix = voice + music * gain_curve * duck
    mix = mix[:, :int(total * SR)]
    mix[:, :int(0.4 * SR)] *= np.linspace(0, 1, int(0.4 * SR))
    mix_path = OUT / 'mix.wav'
    with wave.open(str(mix_path), 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(mix.T, -1, 1) * 32767).astype('<i2').tobytes())

    for sid in ORDER:  # voice vs music balance, for checking
        a, b = int(start[sid] * SR), int((start[sid] + dur[sid] - XF) * SR)
        v = np.sqrt((voice[:, a:b] ** 2).mean() + 1e-12)
        m = np.sqrt(((music * gain_curve * duck)[:, a:b] ** 2).mean() + 1e-12)
        print(f'  {sid:9s} voice/music {20 * np.log10(v / m):5.1f} dB')

    # ---- final
    video_only = OUT / 'video-only.mp4'
    if not audio_only:
        join_clips(paths, video_only)
    final = OUT / 'music-scale-changer-showcase.mp4'
    run(['-i', str(video_only), '-i', str(mix_path), '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
         '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-shortest',
         '-movflags', '+faststart', str(final)])
    upload_master(final)

    def ts(t: float) -> str:
        ms = int(round(t * 1000))
        return f'{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}'
    (OUT / 'music-scale-changer-showcase.srt').write_text(
        ''.join(f'{i + 1}\n{ts(a)} --> {ts(b)}\n{text}\n\n' for i, (a, b, text) in enumerate(srt)), encoding='utf8')

    names = {'hook': 'Too high to sing?', 'audience': 'Who it’s for', 'live': 'Change the key live',
             'memory': 'Fine-tune, reset and memory', 'detect': 'Automatic key detection',
             'download': 'Your own pages, MP3 and MP4', 'fast': 'Fast mode (Windows; Mac and Linux soon)', 'recap': 'Recap'}
    chapters = [f'{int(start[s] // 60)}:{int(start[s] % 60):02d} {names[s]}' for s in ORDER if s in names]
    chapters[0] = '0:00 ' + names['hook']
    (OUT / 'chapters.txt').write_text('\n'.join(chapters) + '\n', encoding='utf8')

    thumb = background()
    d = ImageDraw.Draw(thumb)
    thumb.alpha_composite(icon(260), (1500, 120))
    d.text((120, 300), 'Change the KEY', font=font('seguibl.ttf', 150), fill=INK)
    d.text((120, 500), 'of any song, live', font=font('segoeuib.ttf', 110), fill=(180, 165, 255))
    d.rounded_rectangle([120, 720, 820, 840], 30, fill=VIOLET)
    d.text((165, 738), 'Free Chrome extension', font=font('segoeuib.ttf', 56), fill=(255, 255, 255))
    thumb.convert('RGB').save(OUT / 'thumbnail.jpg', quality=92)
    print('total', f'{total:.1f} s →', final)
    print('\n'.join(chapters))


def upload_master(final: Path) -> Path:
    """A 4K copy for YouTube. YouTube compresses 1080p uploads hard, which blurs the popup's small
    text; 4K uploads get its better codec and several times the bitrate, even when watched at 1080p."""
    out = final.with_name(final.stem + '-4k.mp4')
    run(['-i', str(final), '-map', '0', '-vf', 'scale=3840:2160:flags=lanczos,format=yuv420p',
         '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-r', str(FPS),
         '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
         '-c:a', 'copy', '-movflags', '+faststart', str(out)])
    return out


if __name__ == '__main__':
    if sys.argv[1:] == ['--upload-master']:
        print(upload_master(OUT / 'music-scale-changer-showcase.mp4'))
    else:
        main()
