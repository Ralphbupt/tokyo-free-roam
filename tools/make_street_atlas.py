#!/usr/bin/env python3
"""The pictures on the street furniture (src/street-furniture.js): one atlas, public/street/atlas.png.

    python3 tools/make_street_atlas.py

Layout (1024 x 2560 px; src/street-furniture.js has the same numbers in ATLAS):
  y 0-468      four vending machine fronts, 256 px wide each (fictional drink makers, no real brands)
  y 480-608    eight 128 px road signs: stop (止まれ), 40, 30, no entry, bus stop, parking, one way, no parking
  y 608-2016   fifteen blue direction boards, 512 x 176, two a row: three per district, in AREAS order
               (shibuya, shinjuku, marunouchi, tower, asakusa). Place names only.
  y 2048-2560  road paint, white (or blue) on black, drawn stretched 2x along the road as it is painted:
               止まれ, 40, the diamond before a crossing, the blue bicycle-lane arrow; 256 px wide each
Drawn at twice the size and reduced, so edges are clean. Fonts: Hiragino (macOS).
"""
import os
from PIL import Image, ImageDraw, ImageFont

S = 2
W, H = 1024 * S, 2560 * S
F = "/System/Library/Fonts/"
_fonts = {}


def font(kind, size):
    path = {"goth": "ヒラギノ角ゴシック W6.ttc", "heavy": "ヒラギノ角ゴシック W8.ttc", "light": "ヒラギノ角ゴシック W3.ttc", "maru": "ヒラギノ丸ゴ ProN W4.ttc"}[kind]
    k = (kind, size)
    if k not in _fonts:
        _fonts[k] = ImageFont.truetype(F + path, int(size * S))
    return _fonts[k]


img = Image.new("RGBA", (W, H), (0, 0, 0, 255))
d = ImageDraw.Draw(img)


def R(x0, y0, x1, y1):
    return [x0 * S, y0 * S, x1 * S - 1, y1 * S - 1]


def text(x, y, s, f, fill, anchor="mm"):
    d.text((x * S, y * S), s, font=f, fill=fill, anchor=anchor)


# ---------------------------------------------------------------- vending machines
VENDING = [
    # body colour, header text, header colour, drinks (can colours)
    ((214, 40, 40), "ソラ飲料", (255, 255, 255), [(220, 40, 40), (250, 250, 250), (40, 90, 200), (240, 190, 40), (30, 150, 70), (120, 60, 30)]),
    ((30, 95, 190), "AQUA WAVE", (255, 255, 255), [(70, 160, 230), (250, 250, 250), (40, 60, 140), (200, 230, 250), (240, 120, 40), (30, 150, 70)]),
    ((245, 245, 242), "くもカフェ", (60, 40, 30), [(110, 70, 40), (60, 40, 30), (230, 220, 200), (180, 30, 30), (40, 40, 40), (200, 160, 90)]),
    ((40, 140, 80), "みどり茶舗", (255, 255, 255), [(60, 150, 60), (200, 220, 120), (240, 240, 230), (140, 90, 40), (40, 110, 160), (230, 200, 60)]),
]
for i, (body, name, ncol, cans) in enumerate(VENDING):
    x0, y0 = i * 256, 0
    d.rectangle(R(x0, y0, x0 + 256, y0 + 468), fill=body)
    # header
    d.rectangle(R(x0 + 10, 8, x0 + 246, 50), fill=tuple(max(0, c - 25) for c in body))
    text(x0 + 128, 29, name, font("heavy", 26), ncol)
    # the lit display: three shelves of drinks with price buttons
    d.rectangle(R(x0 + 12, 58, x0 + 244, 300), fill=(248, 250, 255))
    for row in range(3):
        sy = 66 + row * 78
        for k in range(7):
            cx = x0 + 22 + k * 32
            c = cans[(k + row * 3 + i) % len(cans)]
            if (k + row) % 3 == 0:  # a bottle
                d.rounded_rectangle(R(cx, sy + 8, cx + 22, sy + 56), radius=5 * S, fill=c)
                d.rectangle(R(cx + 7, sy, cx + 15, sy + 10), fill=(250, 250, 250))
            else:  # a can
                d.rounded_rectangle(R(cx, sy + 16, cx + 22, sy + 56), radius=3 * S, fill=c)
                d.rectangle(R(cx + 3, sy + 26, cx + 19, sy + 34), fill=(255, 255, 255) if sum(c) < 500 else (40, 40, 40))
            d.rectangle(R(cx, sy + 60, cx + 22, sy + 68), fill=(30, 30, 30))
            d.ellipse(R(cx + 7, sy + 61, cx + 15, sy + 67), fill=(60, 220, 90))
    # coin panel, change window, the opening at the bottom
    d.rectangle(R(x0 + 168, 312, x0 + 240, 400), fill=(40, 40, 44))
    d.rectangle(R(x0 + 178, 322, x0 + 230, 340), fill=(120, 200, 255))
    d.rectangle(R(x0 + 184, 352, x0 + 192, 372), fill=(200, 200, 200))
    d.rectangle(R(x0 + 18, 312, x0 + 156, 400), fill=tuple(max(0, c - 40) for c in body))
    text(x0 + 87, 356, "つめた〜い", font("goth", 18), (255, 255, 255) if sum(body) < 600 else (30, 60, 160))
    d.rectangle(R(x0 + 24, 412, x0 + 232, 456), fill=(18, 18, 20))

# ---------------------------------------------------------------- road signs (128 px cells at y 480)
def cell(k):
    return k * 128, 480


RED, BLUE, WHITE = (200, 20, 30), (20, 70, 170), (250, 250, 250)
# 0 stop: red inverted triangle, white rim, 止まれ
x, y = cell(0)
d.polygon([(x * S + 4 * S, y * S + 10 * S), (x * S + 124 * S, y * S + 10 * S), (x * S + 64 * S, y * S + 118 * S)], fill=WHITE)
d.polygon([(x * S + 14 * S, y * S + 16 * S), (x * S + 114 * S, y * S + 16 * S), (x * S + 64 * S, y * S + 106 * S)], fill=RED)
text(x + 64, y + 42, "止まれ", font("heavy", 22), WHITE)
# 1, 2 speed limits
for k, v in ((1, "40"), (2, "30")):
    x, y = cell(k)
    d.ellipse(R(x + 4, y + 4, x + 124, y + 124), fill=RED)
    d.ellipse(R(x + 18, y + 18, x + 110, y + 110), fill=WHITE)
    text(x + 64, y + 66, v, font("heavy", 52), BLUE)
# 3 no entry
x, y = cell(3)
d.ellipse(R(x + 4, y + 4, x + 124, y + 124), fill=RED)
d.rectangle(R(x + 22, y + 54, x + 106, y + 74), fill=WHITE)
# 4 bus stop: a round plate on a stalk
x, y = cell(4)
d.ellipse(R(x + 4, y + 4, x + 124, y + 124), fill=(250, 250, 248))
d.ellipse(R(x + 10, y + 10, x + 118, y + 118), outline=(20, 110, 60), width=6 * S)
text(x + 64, y + 52, "バス停", font("heavy", 24), (20, 110, 60))
text(x + 64, y + 84, "BUS", font("goth", 20), (20, 20, 20))
# 5 parking
x, y = cell(5)
d.rectangle(R(x + 8, y + 8, x + 120, y + 120), fill=BLUE)
d.rectangle(R(x + 14, y + 14, x + 114, y + 114), outline=WHITE, width=3 * S)
text(x + 64, y + 66, "P", font("heavy", 70), WHITE)
# 6 one way (blue plate, white arrow)
x, y = cell(6)
d.rectangle(R(x + 4, y + 36, x + 124, y + 92), fill=BLUE)
d.polygon([(S * (x + 18), S * (y + 58)), (S * (x + 88), S * (y + 58)), (S * (x + 88), S * (y + 46)), (S * (x + 112), S * (y + 64)), (S * (x + 88), S * (y + 82)), (S * (x + 88), S * (y + 70)), (S * (x + 18), S * (y + 70))], fill=WHITE)
text(x + 64, y + 24, "一方通行", font("heavy", 18), WHITE)
# 7 no parking (blue disc, red rim and slash)
x, y = cell(7)
d.ellipse(R(x + 4, y + 4, x + 124, y + 124), fill=RED)
d.ellipse(R(x + 16, y + 16, x + 112, y + 112), fill=BLUE)
d.line([(S * (x + 30), S * (y + 30)), (S * (x + 98), S * (y + 98))], fill=RED, width=12 * S)

# ---------------------------------------------------------------- direction boards
BOARDS = [
    # shibuya
    (("新宿", "Shinjuku"), ("渋谷駅", "Shibuya Sta."), ("青山", "Aoyama")),
    (("原宿", "Harajuku"), ("代々木", "Yoyogi"), ("表参道", "Omotesando")),
    (("六本木", "Roppongi"), ("恵比寿", "Ebisu"), ("三軒茶屋", "Sangenjaya")),
    # shinjuku
    (("新宿駅", "Shinjuku Sta."), ("中野", "Nakano"), ("四谷", "Yotsuya")),
    (("池袋", "Ikebukuro"), ("渋谷", "Shibuya"), ("新宿御苑", "Shinjuku Gyoen")),
    (("都庁", "Tocho"), ("大久保", "Okubo"), ("市ヶ谷", "Ichigaya")),
    # marunouchi
    (("銀座", "Ginza"), ("日比谷", "Hibiya"), ("東京駅", "Tokyo Sta.")),
    (("日本橋", "Nihombashi"), ("大手町", "Otemachi"), ("皇居", "Imperial Palace")),
    (("築地", "Tsukiji"), ("有楽町", "Yurakucho"), ("京橋", "Kyobashi")),
    # tower
    (("六本木", "Roppongi"), ("芝公園", "Shibakoen"), ("東京タワー", "Tokyo Tower")),
    (("虎ノ門", "Toranomon"), ("麻布十番", "Azabu-juban"), ("浜松町", "Hamamatsucho")),
    (("霞が関", "Kasumigaseki"), ("赤坂", "Akasaka"), ("品川", "Shinagawa")),
    # asakusa
    (("浅草", "Asakusa"), ("上野", "Ueno"), ("押上", "Oshiage")),
    (("言問橋", "Kototoi-bashi"), ("吾妻橋", "Azuma-bashi"), ("両国", "Ryogoku")),
    (("錦糸町", "Kinshicho"), ("蔵前", "Kuramae"), ("向島", "Mukojima")),
]


def arrow(cx, cy, direction, size, fill):
    # a thick arrow pointing up, left or right, centred on (cx, cy), in final px
    s = size
    if direction == "up":
        pts = [(0, -s), (s * 0.6, -s * 0.25), (s * 0.2, -s * 0.25), (s * 0.2, s), (-s * 0.2, s), (-s * 0.2, -s * 0.25), (-s * 0.6, -s * 0.25)]
    else:
        sign = -1 if direction == "left" else 1
        pts = [(sign * s, 0), (sign * s * 0.25, -s * 0.6), (sign * s * 0.25, -s * 0.2), (-sign * s, -s * 0.2), (-sign * s, s * 0.2), (sign * s * 0.25, s * 0.2), (sign * s * 0.25, s * 0.6)]
    d.polygon([((cx + px) * S, (cy + py) * S) for px, py in pts], fill=fill)


for i, (up, left, right) in enumerate(BOARDS):
    x0, y0 = (i % 2) * 512, 608 + (i // 2) * 176
    d.rectangle(R(x0, y0, x0 + 512, y0 + 176), fill=(18, 72, 160))
    d.rectangle(R(x0 + 6, y0 + 6, x0 + 506, y0 + 170), outline=WHITE, width=3 * S)
    # straight on: top centre
    arrow(x0 + 256, y0 + 112, "up", 34, WHITE)
    text(x0 + 256, y0 + 32, up[0], font("heavy", 30), WHITE)
    text(x0 + 256, y0 + 58, up[1], font("goth", 15), WHITE)
    # left and right
    arrow(x0 + 40, y0 + 120, "left", 24, WHITE)
    text(x0 + 120, y0 + 104, left[0], font("heavy", 28), WHITE)
    text(x0 + 120, y0 + 134, left[1], font("goth", 14), WHITE)
    arrow(x0 + 472, y0 + 120, "right", 24, WHITE)
    text(x0 + 392, y0 + 104, right[0], font("heavy", 28), WHITE)
    text(x0 + 392, y0 + 134, right[1], font("goth", 14), WHITE)

# ---------------------------------------------------------------- road paint (stretched 2x along the road)
def paint_cell(k, draw_fn):
    cellimg = Image.new("RGB", (256 * S, 256 * S), (0, 0, 0))
    cd = ImageDraw.Draw(cellimg)
    draw_fn(cd)
    img.paste(cellimg.resize((256 * S, 512 * S), Image.LANCZOS), (k * 256 * S, 2048 * S))


def c_stop(cd):
    cd.text((128 * S, 128 * S), "止まれ", font=font("heavy", 78), fill=(255, 255, 255), anchor="mm")


def c_40(cd):
    cd.text((128 * S, 128 * S), "40", font=font("heavy", 150), fill=(255, 255, 255), anchor="mm")


def c_diamond(cd):
    pts = [(128, 20), (230, 128), (128, 236), (26, 128)]
    cd.polygon([(x * S, y * S) for x, y in pts], outline=(255, 255, 255), width=18 * S)


def c_bike(cd):
    blue = (40, 110, 230)
    cd.polygon([(x * S, y * S) for x, y in [(128, 6), (196, 70), (156, 70), (156, 120), (100, 120), (100, 70), (60, 70)]], fill=blue)
    # a bicycle (no rider): two wheels and a frame
    for cx in (80, 176):
        cd.ellipse([(cx - 38) * S, 150 * S, (cx + 38) * S, 226 * S], outline=blue, width=9 * S)
    cd.line([(80 * S, 188 * S), (120 * S, 150 * S), (176 * S, 188 * S)], fill=blue, width=9 * S)
    cd.line([(120 * S, 150 * S), (150 * S, 150 * S), (176 * S, 188 * S)], fill=blue, width=9 * S)


for k, fn in enumerate([c_stop, c_40, c_diamond, c_bike]):
    paint_cell(k, fn)

out = img.resize((W // S, H // S), Image.LANCZOS).convert("RGB")
os.makedirs("public/street", exist_ok=True)
out.save("public/street/atlas.png", optimize=True)
print("public/street/atlas.png", out.size)
