# Draws the sheet of adverts that Times Square's screens show (tools/blender_facade.py, ADS): 8 x 4 posters,
# 512 px each, for brands that do not exist.
#   python3 tools/make_ads.py export/ads.png
import colorsys
import math
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

COLS, ROWS, CELL, S = 8, 4, 512, 2  # drawn at S times the size, then reduced: clean edges
N = CELL * S
SUPP = "/System/Library/Fonts/Supplemental/"
FONTS = {
    "impact": (SUPP + "Impact.ttf", 0), "black": (SUPP + "Arial Black.ttf", 0), "futura": (SUPP + "Futura.ttc", 2),
    "din": (SUPP + "DIN Condensed Bold.ttf", 0), "didot": (SUPP + "Didot.ttc", 0), "bodoni": (SUPP + "Bodoni 72.ttc", 2),
    "avenir": ("/System/Library/Fonts/Avenir Next.ttc", 0), "helv": ("/System/Library/Fonts/HelveticaNeue.ttc", 1),
}
NAMES = ["NOVELLE", "LUMARA", "KITEWAY", "VANTRA", "PRISMA", "AURELO", "PULSARA", "MOXIA", "NIMBA", "EMBERLY", "FJORDE",
         "QUILLO", "RIVETTA", "SOLACIA", "UMBRIO", "VERVO", "WRENNA", "XYLA", "YONDRA", "ZEPHYRA", "CINDRA", "DRIFTWELL",
         "HELIXA", "JUNOVA", "KOVARI", "MIRELLE", "OPALINE", "TERRANE", "BRISKA", "GLIMT", "HALDEN", "ORLO"]
LINES = ["NEW SEASON", "FEEL IT ALL", "MADE FOR NIGHTS", "OPEN LATE", "EVERY DAY", "COMING SOON", "GO FURTHER",
         "SINCE 1987", "TASTE THE CITY", "ONLY IN THEATERS", "LIVE ON STAGE", "THE NEW SOUND", "NOW OPEN", "TRY IT FREE"]
SHOUTS = ["-50%", "2 FOR 1", "NEW", "24/7", "LIVE", "NOW", "XL", "HOT", "5G", "4K"]


def font(key, size):
    path, index = FONTS[key]
    try:
        return ImageFont.truetype(path, int(size), index=index)
    except OSError:
        return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", int(size))


def rgb(h, s, v):
    return tuple(int(255 * c) for c in colorsys.hsv_to_rgb(h % 1.0, s, v))


def fitted(draw, text, key, width, most):
    """The largest size at which text is no wider than width."""
    size = most
    while size > 12 and draw.textlength(text, font=font(key, size)) > width:
        size -= 4
    return font(key, size)


def centred(draw, y, text, f, fill, spacing=0):
    if not spacing:
        draw.text((N / 2, y), text, font=f, fill=fill, anchor="mm")
        return
    widths = [draw.textlength(c, font=f) + spacing for c in text]
    x = N / 2 - (sum(widths) - spacing) / 2
    for c, w in zip(text, widths):
        draw.text((x, y), c, font=f, fill=fill, anchor="lm")
        x += w


def gradient(top, bottom, angle=0.0):
    yy, xx = np.mgrid[0:N, 0:N] / N
    t = np.clip(yy * math.cos(angle) + xx * math.sin(angle), 0, 1)[..., None]
    return Image.fromarray((np.array(top) * (1 - t) + np.array(bottom) * t).astype(np.uint8), "RGB")


def glow(colour, at, reach):
    yy, xx = np.mgrid[0:N, 0:N] / N
    t = np.clip(1 - np.hypot(xx - at[0], yy - at[1]) / reach, 0, 1)[..., None] ** 1.6
    return Image.fromarray((np.array(colour) * t + np.array((8, 8, 12)) * (1 - t)).astype(np.uint8), "RGB")


def wordmark(r, name):
    h = r.random()
    im = Image.new("RGB", (N, N), rgb(h, 0.85, 0.75))
    d = ImageDraw.Draw(im)
    key = r.choice(["impact", "futura", "black", "din"])
    kind = r.random()
    if kind < 0.4:
        d.ellipse((N * 0.4, N * 0.1, N * 0.6, N * 0.3), fill="white")
    elif kind < 0.7:
        d.polygon([(N * 0.5, N * 0.08), (N * 0.62, N * 0.3), (N * 0.38, N * 0.3)], fill="white")
    else:
        d.rectangle((N * 0.08, N * 0.2, N * 0.92, N * 0.225), fill="white")
    centred(d, N * 0.52, name, fitted(d, name, key, N * 0.84, N * 0.34), "white")
    centred(d, N * 0.8, r.choice(LINES), font("avenir", N * 0.055), "white", spacing=N * 0.012)
    return im


def split(r, name):
    h = r.random()
    a, b = rgb(h, 0.8, 0.85), rgb(h + r.choice([0.08, 0.5, 0.33]), 0.75, 0.3)
    im = Image.new("RGB", (N, N), a)
    d = ImageDraw.Draw(im)
    lean = r.uniform(-0.25, 0.25) * N
    d.polygon([(N * 0.5 + lean, 0), (N, 0), (N, N), (N * 0.5 - lean, N)], fill=b)
    d.ellipse((N * 0.22, N * 0.12, N * 0.78, N * 0.68), fill=(250, 248, 240))
    centred(d, N * 0.4, r.choice(SHOUTS), fitted(d, "-50%", "black", N * 0.44, N * 0.2), b)
    centred(d, N * 0.83, name, fitted(d, name, "futura", N * 0.8, N * 0.16), "white")
    return im


def sale(r, name):
    h = r.choice([0.14, 0.0, 0.97, 0.55, 0.3])
    ground, ink = rgb(h, 0.9, 0.98), (20, 18, 24)
    im = Image.new("RGB", (N, N), ground)
    d = ImageDraw.Draw(im)
    points, c = [], (N * 0.5, N * 0.43)
    for i in range(32):  # a star burst behind the number
        rad = N * (0.44 if i % 2 else 0.34)
        points.append((c[0] + rad * math.cos(i * math.pi / 16), c[1] + rad * math.sin(i * math.pi / 16)))
    d.polygon(points, fill=(255, 255, 255))
    shout = r.choice(SHOUTS)
    centred(d, N * 0.43, shout, fitted(d, shout, "impact", N * 0.56, N * 0.36), ink)
    d.rectangle((0, N * 0.8, N, N), fill=ink)
    centred(d, N * 0.9, name, fitted(d, name, "din", N * 0.8, N * 0.15), ground, spacing=N * 0.01)
    return im


def show(r, name):
    h = r.random()
    im = glow(rgb(h, 0.85, 0.95), (r.uniform(0.3, 0.7), r.uniform(0.25, 0.5)), r.uniform(0.6, 0.9))
    d = ImageDraw.Draw(im)
    key = r.choice(["didot", "bodoni"])
    centred(d, N * 0.5, name, fitted(d, name + "MM", key, N * 0.9, N * 0.24), (255, 250, 240), spacing=N * 0.012)
    d.rectangle((N * 0.3, N * 0.635, N * 0.7, N * 0.642), fill=(255, 250, 240))
    centred(d, N * 0.72, r.choice(LINES), font("avenir", N * 0.05), (255, 250, 240), spacing=N * 0.014)
    centred(d, N * 0.14, r.choice(["A NEW MUSICAL", "THE SERIES", "WORLD TOUR", "SEASON TWO"]), font("avenir", N * 0.045), rgb(h, 0.35, 1.0), spacing=N * 0.014)
    return im


def product(r, name):
    h = r.random()
    im = gradient(rgb(h, 0.55, 0.95), rgb(h + 0.08, 0.8, 0.45), r.uniform(-0.5, 0.5))
    d = ImageDraw.Draw(im)
    x0, x1 = N * 0.12, N * 0.44
    if r.random() < 0.5:  # a phone
        d.rounded_rectangle((x0, N * 0.14, x1, N * 0.86), radius=N * 0.045, fill=(16, 16, 20))
        d.rounded_rectangle((x0 + N * 0.018, N * 0.165, x1 - N * 0.018, N * 0.835), radius=N * 0.03, fill=rgb(h + 0.5, 0.6, 0.95))
        d.ellipse((x0 + N * 0.1, N * 0.36, x1 - N * 0.1, N * 0.36 + (x1 - x0 - N * 0.2)), fill="white")
    else:  # a can
        d.rounded_rectangle((x0 + N * 0.04, N * 0.16, x1 - N * 0.04, N * 0.86), radius=N * 0.05, fill=(238, 238, 242))
        d.rectangle((x0 + N * 0.04, N * 0.36, x1 - N * 0.04, N * 0.62), fill=rgb(h + 0.5, 0.85, 0.85))
        d.rectangle((x0 + N * 0.07, N * 0.16, x0 + N * 0.1, N * 0.86), fill=(255, 255, 255))
    f = fitted(d, name, "futura", N * 0.46, N * 0.13)
    d.text((N * 0.5, N * 0.36), name, font=f, fill="white", anchor="lm")
    d.text((N * 0.5, N * 0.5), r.choice(LINES), font=font("avenir", N * 0.042), fill="white", anchor="lm")
    d.rounded_rectangle((N * 0.5, N * 0.62, N * 0.82, N * 0.74), radius=N * 0.06, fill="white")
    d.text((N * 0.66, N * 0.68), r.choice(["$9.99", "$199", "FREE", "$4"]), font=font("black", N * 0.06), fill=rgb(h + 0.08, 0.8, 0.45), anchor="mm")
    return im


def bars(r, name):
    h = r.random()
    im = Image.new("RGB", (N, N), (12, 12, 16))
    d = ImageDraw.Draw(im)
    words = r.sample(["LIVE", "LOUD", "NOW", "MORE", "FAST", "BOLD", "REAL", "OPEN"], 3) + [name]
    for i, word in enumerate(words):
        y0, y1 = N * i / 4, N * (i + 1) / 4
        fill = rgb(h + 0.09 * i, 0.85, 0.95) if i % 2 == 0 else (245, 245, 240)
        d.rectangle((0, y0 + N * 0.008, N, y1 - N * 0.008), fill=fill)
        ink = (12, 12, 16) if i % 2 else (255, 255, 255)
        centred(d, (y0 + y1) / 2, word, fitted(d, word, "impact" if i < 3 else "futura", N * 0.86, N * 0.19), ink)
    return im


def main(out):
    r = random.Random(11)
    kinds = [wordmark, split, sale, show, product, bars]
    sheet = Image.new("RGB", (COLS * CELL, ROWS * CELL))
    for i, name in enumerate(NAMES[: COLS * ROWS]):
        card = kinds[i % len(kinds)](r, name).resize((CELL, CELL), Image.LANCZOS)
        sheet.paste(card, ((i % COLS) * CELL, (i // COLS) * CELL))
    sheet.save(out)
    sheet.resize((COLS * 160, ROWS * 160), Image.LANCZOS).save(out.replace(".png", "-preview.jpg"), quality=88)
    print(out, sheet.size)


main(sys.argv[1] if len(sys.argv) > 1 else "ads.png")
