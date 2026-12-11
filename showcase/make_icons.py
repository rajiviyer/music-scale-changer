"""Draw the extension icon (a note with up/down arrows on a violet tile) at 16/32/48/128 px."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024


def draw() -> Image.Image:
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    # tile with a diagonal violet gradient
    grad = Image.new('RGBA', (S, S))
    gp = grad.load()
    for y in range(S):
        for x in range(S):
            t = (x + y) / (2 * S)
            gp[x, y] = (int(124 + (88 - 124) * t), int(92 + (60 - 92) * t), int(255 + (214 - 255) * t), 255)
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=230, fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    white = (255, 255, 255, 255)
    # eighth note
    d.ellipse([190, 590, 410, 780], fill=white)
    d.rectangle([360, 250, 415, 690], fill=white)
    d.polygon([(415, 250), (520, 320), (520, 400), (415, 340)], fill=white)
    # up and down arrows
    d.polygon([(735, 220), (845, 360), (772, 360), (772, 470), (698, 470), (698, 360), (625, 360)], fill=white)
    d.polygon([(735, 810), (845, 670), (772, 670), (772, 560), (698, 560), (698, 670), (625, 670)], fill=(255, 255, 255, 190))
    return img


if __name__ == '__main__':
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    big = draw()
    for size in (16, 32, 48, 128):
        big.resize((size, size), Image.LANCZOS).save(out / f'icon-{size}.png')
    big.resize((512, 512), Image.LANCZOS).save(out / 'icon-512.png')
