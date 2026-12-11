"""
Channel art for "Made to Matter": the YouTube banner (2560x1440) and a profile picture (800x800).

YouTube shows the whole banner only on TVs; phones and desktops crop it to the centre 1546x423
(the safe area), so all text and logos sit inside it.

Usage: python make_banner.py [out_dir]     (default showcase/build/out/channel)
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
FONTS = Path('C:/Windows/Fonts')
ICON = ROOT / 'public' / 'icons' / 'icon-128.png'
W, H = 2560, 1440
SAFE_W, SAFE_H = 1546, 423
INK = (238, 240, 246)
MUTED = (160, 167, 186)
VIOLET = (124, 92, 255)
TEAL = (20, 184, 166)
AMBER = (245, 166, 35)
ROSE = (236, 72, 153)
SKY = (56, 152, 236)


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / name), size)


def backdrop(w: int, h: int) -> Image.Image:
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    img = np.zeros((h, w, 3), np.float32) + np.array([11, 13, 18], np.float32)
    for cx, cy, rx, ry, color, k in [(0.78, 0.25, 0.32, 0.45, (90, 60, 210), 0.55),
                                     (0.18, 0.80, 0.30, 0.40, (20, 140, 125), 0.40),
                                     (0.50, 0.55, 0.40, 0.25, (60, 40, 120), 0.20)]:
        g = np.exp(-(((x - cx * w) / (rx * w)) ** 2 + ((y - cy * h) / (ry * h)) ** 2))
        img += g[..., None] * np.array(color, np.float32) * k
    # faint dot grid: a workbench feel
    grid = ((x % 48 < 2) & (y % 48 < 2)).astype(np.float32) * 10
    img += grid[..., None]
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).convert('RGBA')


def shadow(size: tuple[int, int], radius: int, blur: int = 22, alpha: int = 150, pad: int = 50) -> Image.Image:
    img = Image.new('RGBA', (size[0] + 2 * pad, size[1] + 2 * pad), (0, 0, 0, 0))
    ImageDraw.Draw(img).rounded_rectangle([pad, pad + 8, pad + size[0], pad + size[1] + 8], radius, fill=(0, 0, 0, alpha))
    return img.filter(ImageFilter.GaussianBlur(blur))


def tile(size: int, color: tuple[int, int, int], glyph: str) -> Image.Image:
    """A small app-icon tile with a simple drawn symbol."""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = size // 5
    top = tuple(min(255, c + 40) for c in color)
    for i in range(size):  # vertical gradient
        t = i / size
        c = tuple(int(top[k] * (1 - t) + color[k] * t) for k in range(3))
        d.line([(0, i), (size, i)], fill=c + (255,))
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], r, fill=255)
    img.putalpha(mask)
    d = ImageDraw.Draw(img)
    s, w = size, max(3, size // 14)
    white = (255, 255, 255, 240)
    if glyph == 'check':
        d.line([(s * .28, s * .52), (s * .44, s * .68), (s * .74, s * .34)], fill=white, width=w, joint='curve')
    elif glyph == 'bolt':
        d.polygon([(s * .56, s * .18), (s * .30, s * .56), (s * .48, s * .56), (s * .42, s * .82), (s * .70, s * .42), (s * .52, s * .42)], fill=white)
    elif glyph == 'chart':
        for i, hgt in enumerate((.30, .48, .38, .60)):
            x0 = s * (.24 + i * .14)
            d.rounded_rectangle([x0, s * (.78 - hgt), x0 + s * .09, s * .78], 3, fill=white)
    elif glyph == 'chat':
        d.rounded_rectangle([s * .22, s * .26, s * .78, s * .64], s // 10, outline=white, width=w)
        d.polygon([(s * .34, s * .62), (s * .34, s * .78), (s * .50, s * .63)], fill=white)
    elif glyph == 'grid':
        for i in range(2):
            for j in range(2):
                x0, y0 = s * (.26 + i * .26), s * (.26 + j * .26)
                d.rounded_rectangle([x0, y0, x0 + s * .2, y0 + s * .2], 4, fill=white)
    return img


def wordmark(d: ImageDraw.ImageDraw, x: int, y: int, size: int) -> int:
    """'Made to Matter' with 'Matter' in violet; returns the width."""
    f = font('segoeuib.ttf', size)
    parts = [('Made to ', INK), ('Matter', (170, 150, 255))]
    cx = x
    for text, color in parts:
        d.text((cx, y), text, font=f, fill=color)
        cx += d.textlength(text, font=f)
    return int(cx - x)


def banner(out: Path) -> None:
    img = backdrop(W, H)
    d = ImageDraw.Draw(img)
    sx, sy = (W - SAFE_W) // 2, (H - SAFE_H) // 2  # safe area top-left: (507, 508)

    # app tiles on the left of the safe area: a small cluster, the real app icon among them
    tiles = [(Image.open(ICON).convert('RGBA').resize((150, 150), Image.LANCZOS), 0, 0),
             (tile(118, TEAL, 'check'), 168, 20), (tile(118, AMBER, 'bolt'), 30, 168),
             (tile(118, ROSE, 'chat'), 168, 158), (tile(96, SKY, 'chart'), 300, 90)]
    ox, oy = sx + 60, sy + 40
    for t, dx, dy in tiles:
        img.alpha_composite(shadow(t.size, t.size[0] // 5), (ox + dx - 50, oy + dy - 50))
        img.alpha_composite(t, (ox + dx, oy + dy))

    # name and tagline, right of the tiles, inside the safe area
    tx = sx + 490
    wordmark(d, tx, sy + 70, 120)
    d.text((tx + 6, sy + 222), 'Imagine. Build. Make a Difference.', font=font('segoeui.ttf', 50), fill=MUTED)
    chip_y = sy + 312
    cx = tx + 4
    for label in ('Music', 'Science', 'Technology', 'Everyday life'):
        f = font('seguisb.ttf', 30)
        tw = d.textlength(label, font=f)
        d.rounded_rectangle([cx, chip_y, cx + tw + 44, chip_y + 54], 27, fill=(28, 31, 44), outline=(70, 60, 140), width=2)
        d.text((cx + 22, chip_y + 8), label, font=f, fill=INK)
        cx += tw + 64
    img.convert('RGB').save(out / 'banner.png', optimize=True)


def safe_area_preview(out: Path) -> None:
    """The banner with the device crops marked, for checking."""
    img = Image.open(out / 'banner.png').convert('RGB')
    d = ImageDraw.Draw(img)
    for w, h, color in ((SAFE_W, SAFE_H, (255, 80, 80)), (2560, 423, (255, 200, 0)), (1855, 423, (80, 200, 255))):
        d.rectangle([(W - w) // 2, (H - h) // 2, (W + w) // 2, (H + h) // 2], outline=color, width=4)
    img.resize((1280, 720)).save(out / 'banner-safe-area-preview.jpg', quality=88)


def profile(out: Path) -> None:
    s = 800
    img = backdrop(s, s)
    d = ImageDraw.Draw(img)
    # one bold monogram tile with two small accent tiles: reads well even as a tiny circle
    big = tile(440, VIOLET, 'none')
    img.alpha_composite(shadow(big.size, 88, 28, 180), (180 - 50, 180 - 50))
    img.alpha_composite(big, (180, 180))
    for t, x, y in [(tile(130, TEAL, 'check'), 530, 120), (tile(130, AMBER, 'bolt'), 140, 550)]:
        img.alpha_composite(shadow(t.size, 26, 14, 170), (x - 50, y - 50))
        img.alpha_composite(t, (x, y))
    d = ImageDraw.Draw(img)
    f = font('segoeuib.ttf', 300)
    l, t_, r, b = d.textbbox((0, 0), 'M', font=f)
    d.text((400 - (l + r) / 2, 400 - (t_ + b) / 2), 'M', font=f, fill=(255, 255, 255))
    img.convert('RGB').save(out / 'profile.png', optimize=True)


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'showcase' / 'build' / 'out' / 'channel'
    out.mkdir(parents=True, exist_ok=True)
    banner(out)
    safe_area_preview(out)
    profile(out)
    print('channel art →', out)


if __name__ == '__main__':
    main()
