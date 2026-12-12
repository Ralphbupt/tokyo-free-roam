# Draws the two texture atlases for Tokyo's street signs (src/signs.js, tools/signage.mjs): the narrow
# vertical signboards that stick out from the facades (袖看板), flat window and fascia signs, and rooftop
# billboards. Every shop and brand on them is made up; the type is the system's Hiragino.
#
#   python3 tools/make_signs.py            -> public/signs/signs-v.png, signs-h.png, signs-s.png, signs.json, signs-f.png, signs-f.json
#   python3 tools/make_signs.py --fascia   -> only signs-f.png, signs-f.json
#   python3 tools/make_signs.py --preview <folder>   also writes reduced previews there (not loaded)
#
# Layout (fixed; src/signs.js has the same numbers):
#   signs-v.png 2048 x 2048: 64 vertical tiles of 128 x 512, 16 across, 4 down        -> tiles 0..63
#   signs-h.png 2048 x 2048: 32 horizontal tiles of 512 x 128, 4 across, 8 down (top half)  -> 64..95
#                            16 billboards of 512 x 256, 4 across, 4 down (bottom half)      -> 96..111
#   signs-s.png 2048 x 2048: what the big screens play (src/signs.js reads it; the tile numbers are its own)
#                            20 landscape adverts of 512 x 288 (16:9), 4 across, 5 down       -> s0..s19
#                            6 portrait adverts of 256 x 456 (9:16) along y 1440               -> p0..p5
#                            4 brand strips of 128 x 608 for Ginza's lit facades, x 1536 on   -> g0..g3
#                            8 brand plates of 384 x 76 under the portrait screens (y 1896)    -> gp0..gp7
#   signs-f.png 2048 x 2048: the shop fronts' own name boards (門頭, src/shaders.js buildingMaterial): 32 tiles
#                            of 1024 x 112, 2 across, 16 down, each in a 128 px row with its edge rows repeated
#                            above and below (no bleeding between rows). Tile f = row * 2 + column. The name sits
#                            in the middle 44% and the ends are plain ground, so the shader can run a tile's edge
#                            out to any width of shop. The order is the shader's: categories in fixed ranges.
# Tile colours are the printed panel by day; at night the game makes the same colours glow, so a dark
# ground stays dark and only the lettering lights (neon), while a coloured acrylic panel glows all over.
import colorsys
import json
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

S = 2  # drawn at twice the size, then reduced: clean edges
F = "/System/Library/Fonts/"
FONTS = {
    "goth": (F + "ヒラギノ角ゴシック W6.ttc", 0),
    "heavy": (F + "ヒラギノ角ゴシック W8.ttc", 0),
    "black": (F + "ヒラギノ角ゴシック W9.ttc", 0),
    "light": (F + "ヒラギノ角ゴシック W3.ttc", 0),
    "maru": (F + "ヒラギノ丸ゴ ProN W4.ttc", 0),
    "mincho": (F + "ヒラギノ明朝 ProN.ttc", 2),
    "mincho3": (F + "ヒラギノ明朝 ProN.ttc", 0),
}
_cache = {}


def font(key, size):
    k = (key, int(size))
    if k not in _cache:
        path, index = FONTS[key]
        _cache[k] = ImageFont.truetype(path, int(size), index=index)
    return _cache[k]


# ---------------------------------------------------------------- palettes: (ground, ink, accent, style)
# style "panel": lit acrylic box, all of it glows at night;  "neon": dark ground, the letters glow
PAL = {
    "red": ((196, 28, 36), (255, 255, 255), (255, 214, 0), "panel"),
    "yellow": ((255, 214, 0), (20, 20, 20), (210, 30, 30), "panel"),
    "blue": ((18, 70, 170), (255, 255, 255), (255, 230, 80), "panel"),
    "green": ((10, 128, 72), (255, 255, 255), (255, 240, 150), "panel"),
    "white": ((246, 244, 238), (25, 25, 25), (200, 30, 40), "panel"),
    "whitered": ((248, 246, 240), (200, 24, 30), (30, 30, 30), "panel"),
    "whiteblue": ((246, 246, 244), (20, 60, 150), (220, 40, 40), "panel"),
    "black": ((22, 22, 24), (255, 255, 255), (255, 200, 40), "panel"),
    "blackyellow": ((24, 24, 24), (255, 214, 0), (255, 255, 255), "panel"),
    "orange": ((240, 120, 20), (255, 255, 255), (60, 30, 10), "panel"),
    "navy": ((16, 24, 60), (255, 255, 255), (240, 200, 90), "panel"),
    "wine": ((110, 16, 40), (255, 236, 200), (240, 200, 90), "panel"),
    "cream": ((242, 230, 200), (110, 40, 20), (180, 30, 30), "panel"),
    "pink": ((236, 72, 150), (255, 255, 255), (255, 240, 120), "panel"),
    "purple": ((96, 40, 150), (255, 255, 255), (255, 220, 120), "panel"),
    "teal": ((0, 132, 140), (255, 255, 255), (255, 230, 120), "panel"),
    "neonpink": ((12, 8, 18), (255, 70, 180), (120, 220, 255), "neon"),
    "neonblue": ((8, 10, 20), (70, 190, 255), (255, 90, 200), "neon"),
    "neongreen": ((8, 14, 12), (90, 255, 150), (255, 230, 90), "neon"),
    "neonred": ((16, 8, 8), (255, 60, 50), (255, 210, 90), "neon"),
    "neonviolet": ((12, 8, 20), (190, 110, 255), (255, 120, 200), "neon"),
    "neonamber": ((16, 10, 6), (255, 170, 40), (255, 240, 200), "neon"),
    "gold": ((14, 14, 14), (214, 180, 110), (240, 230, 210), "panel"),
    "ivory": ((236, 232, 222), (40, 36, 30), (150, 120, 70), "panel"),
}

# ---------------------------------------------------------------- the made-up shops
# Vertical signs: (category, small label over the name or "", name set vertically, palette, font)
# Categories steer where a sign may go (tools/signage.mjs): nightlife only in the entertainment zones,
# clinics and schools anywhere, the elegant strips only on Ginza's Chuo-dori.
VERT = [
    ("izakaya", "居酒屋", "ほたる", "red", "heavy"),
    ("izakaya", "炉端", "かもめ亭", "cream", "mincho"),
    ("izakaya", "大衆酒場", "ことぶき", "yellow", "heavy"),
    ("izakaya", "酒処", "つきみ", "navy", "mincho"),
    ("izakaya", "やきとり", "鶴丸", "red", "mincho"),
    ("izakaya", "串焼", "とんび", "black", "heavy"),
    ("izakaya", "海鮮", "波の音", "blue", "heavy"),
    ("izakaya", "立ち飲み", "かどや", "orange", "heavy"),
    ("karaoke", "", "カラオケ", "neonpink", "heavy"),
    ("karaoke", "カラオケ", "ミント", "teal", "heavy"),
    ("karaoke", "カラオケ", "ルミナ", "purple", "heavy"),
    ("karaoke", "カラオケ", "うたげ", "neonviolet", "heavy"),
    ("drug", "", "くすり", "whitered", "black"),
    ("drug", "ドラッグ", "あおば", "blue", "black"),
    ("drug", "", "ひなた薬局", "whiteblue", "heavy"),
    ("drug", "ドラッグ", "つばさ", "yellow", "black"),
    ("food", "麺屋", "そら", "black", "mincho"),
    ("food", "らーめん", "灯", "red", "mincho"),
    ("food", "中華そば", "みなと", "yellow", "heavy"),
    ("food", "焼肉", "ほむら", "black", "heavy"),
    ("food", "ホルモン", "あかね", "red", "heavy"),
    ("food", "すし", "汐見", "white", "mincho"),
    ("food", "とんかつ", "まるやま", "cream", "heavy"),
    ("food", "中華料理", "福来", "red", "heavy"),
    ("food", "餃子", "てん", "yellow", "black"),
    ("food", "カレー", "スパイス堂", "orange", "heavy"),
    ("food", "そば処", "松風", "ivory", "mincho"),
    ("food", "天ぷら", "竹乃", "navy", "mincho"),
    ("cafe", "喫茶", "灯台", "wine", "mincho"),
    ("cafe", "純喫茶", "ミモザ", "cream", "mincho"),
    ("cafe", "まんが喫茶", "ほしぞら", "green", "heavy"),
    ("cafe", "ネットカフェ", "ルーム25", "blue", "heavy"),
    ("clinic", "", "あさひ坂歯科", "whiteblue", "goth"),
    ("clinic", "", "さくら通り歯科", "white", "goth"),
    ("clinic", "", "つばめ眼科", "whiteblue", "goth"),
    ("clinic", "内科", "こばやし医院", "white", "goth"),
    ("clinic", "整体", "ゆるり", "green", "maru"),
    ("clinic", "鍼灸", "あおい", "teal", "maru"),
    ("service", "不動産", "いろは住宅", "green", "heavy"),
    ("service", "英会話", "ブリッジ", "blue", "heavy"),
    ("service", "学習塾", "ひらめき", "orange", "heavy"),
    ("service", "美容室", "リーフ", "white", "maru"),
    ("service", "", "貸会議室", "whiteblue", "goth"),
    ("service", "質", "松葉屋", "navy", "mincho"),
    ("service", "", "金券ふくろう", "yellow", "black"),
    ("service", "", "ネイルサロン", "pink", "maru"),
    ("play", "", "ビリヤード", "neongreen", "heavy"),
    ("play", "", "麻雀", "green", "black"),
    ("play", "雀荘", "白鷺", "navy", "heavy"),
    ("play", "", "ダーツ", "neonblue", "heavy"),
    ("play", "", "ゲームセンター", "neonviolet", "heavy"),
    ("play", "", "ボウリング", "neonred", "heavy"),
    ("bar", "", "スナック ゆかり", "neonpink", "maru"),
    ("bar", "BAR", "月光", "neonamber", "mincho"),
    ("bar", "", "ワインバル", "wine", "mincho"),
    ("bar", "ダイニング", "こもれび", "neonamber", "maru"),
    ("bar", "", "占い 星の館", "neonviolet", "mincho"),
    ("bar", "", "ホルモン酒場", "neonred", "heavy"),
    # Ginza: long strips, quiet colours, the lettering spaced out
    ("elegant", "", "時計 宝飾", "gold", "mincho"),
    ("elegant", "", "銀座 画廊", "ivory", "mincho"),
    ("elegant", "", "和菓子 しらつゆ", "ivory", "mincho"),
    ("elegant", "", "眼鏡 杉野", "gold", "mincho"),
    ("elegant", "", "洋食 銀杏亭", "wine", "mincho"),
    ("elegant", "", "鞄 革工房", "gold", "mincho"),
]

# Flat horizontal signs: (category, text, palette, font, small line)
HORZ = [
    ("izakaya", "居酒屋 ほたる", "red", "heavy", "2F"),
    ("izakaya", "大衆酒場 ことぶき", "yellow", "heavy", "3F"),
    ("karaoke", "カラオケ ミント", "teal", "heavy", "全室禁煙"),
    ("karaoke", "カラオケ ルミナ", "neonpink", "heavy", "4F・5F"),
    ("drug", "ドラッグ あおば", "blue", "black", "毎日営業"),
    ("drug", "ひなた薬局", "whiteblue", "heavy", "処方せん受付"),
    ("food", "麺屋 そら", "black", "mincho", "1F"),
    ("food", "焼肉 ほむら", "black", "heavy", "B1"),
    ("food", "中華そば みなと", "yellow", "heavy", "深夜営業"),
    ("food", "とんかつ まるやま", "cream", "heavy", "2F"),
    ("cafe", "喫茶 灯台", "wine", "mincho", "2F"),
    ("cafe", "まんが喫茶 ほしぞら", "green", "heavy", "24時間"),
    ("clinic", "あさひ坂歯科", "whiteblue", "goth", "3F"),
    ("clinic", "つばめ眼科", "white", "goth", "4F"),
    ("clinic", "こばやし内科", "white", "goth", "2F"),
    ("clinic", "整体 ゆるり", "green", "maru", "5F"),
    ("service", "英会話 ブリッジ", "blue", "heavy", "6F"),
    ("service", "学習塾 ひらめき", "orange", "heavy", "3F"),
    ("service", "いろは不動産", "green", "heavy", "賃貸・売買"),
    ("service", "美容室 リーフ", "white", "maru", "2F"),
    ("service", "貸会議室", "whiteblue", "goth", "7F"),
    ("service", "金券 ふくろう", "yellow", "black", "高価買取"),
    ("play", "ビリヤード キュー", "neongreen", "heavy", "4F"),
    ("play", "麻雀 こまち", "green", "black", "3F"),
    ("play", "ゲームセンター", "neonviolet", "heavy", "B1〜3F"),
    ("bar", "BAR 月光", "neonamber", "mincho", "5F"),
    ("bar", "スナック ゆかり", "neonpink", "maru", "3F"),
    ("bar", "ワインバル いちじく", "wine", "mincho", "2F"),
    ("elegant", "時計・宝飾", "gold", "mincho", ""),
    ("elegant", "銀座 画廊", "ivory", "mincho", ""),
    ("elegant", "和菓子 しらつゆ", "ivory", "mincho", ""),
    ("elegant", "洋食 銀杏亭", "wine", "mincho", ""),
]

# Rooftop billboards and the adverts on the big screens: (category, headline, subline, maker, palette)
BILL = [
    ("ad", "冷たい麦茶", "夏は、ごくごく。", "そよかぜ飲料", "teal"),
    ("ad", "炭酸水 しゅわ", "強炭酸、新登場", "しゅわ飲料", "blue"),
    ("ad", "カップめん つるり", "お湯を注いで3分", "つるり食品", "orange"),
    ("ad", "旅は、ゆっくり。", "ことり観光の温泉旅", "ことり観光", "green"),
    ("ad", "この街で、暮らそう。", "新築マンション 好評分譲中", "あおば住宅", "white"),
    ("ad", "映画『夜の灯』", "全国ロードショー", "灯映画社", "black"),
    ("ad", "歯みがき しろかぜ", "毎日の、白い歯に。", "しろかぜ製薬", "whiteblue"),
    ("ad", "ルミナ電機", "新しい4Kテレビ", "ルミナ電機", "navy"),
    ("ad", "はやて引越センター", "見積もり無料", "はやて運輸", "yellow"),
    ("ad", "ふたば英会話", "春の入会キャンペーン", "ふたば英会話", "red"),
    ("ad", "みのり銀行", "かんたん口座開設", "みのり銀行", "green"),
    ("ad", "ねむり枕", "ぐっすり、朝まで。", "ねむり寝具", "purple"),
    ("ad", "ソラノ航空", "新しい空の旅へ", "ソラノ航空", "blue"),
    ("ad", "つぼやカレー", "新発売 スパイス中辛", "つぼや食品", "orange"),
    ("ad", "求人 しごとの森", "アルバイト探しはここ", "しごとの森", "pink"),
    ("ad", "しらつゆ", "銀座の和菓子", "和菓子 しらつゆ", "ivory"),
]

# The shop fronts' name boards (signs-f.png): (category, name, small line or "", look, ground, ink, accent, font)
# looks: "konbini" a white board with two bands of colour along its foot; "panel" a printed board; "wood" dark
# timber with the name carved in; "fine" a dark or pale board with a thin line around the name (boutiques).
# Ranges (the shader picks by them): 0-2 convenience stores, 3-7 izakaya, 8-11 cafes and bakeries, 12-14
# drugstores, 15-20 eateries, 21-24 boutiques, 25-28 old shops (Asakusa), 29-31 everyday services.
# Every name is made up, and no convenience store or drugstore uses a real chain's colours.
FASCIA = [
    ("konbini", "ひだまりマート", "24h", "konbini", (248, 248, 246), (0, 128, 128), (236, 104, 84), "heavy"),
    ("konbini", "まいにちストア", "24h", "konbini", (248, 247, 244), (122, 46, 120), (150, 196, 40), "heavy"),
    ("konbini", "コトリ24", "", "konbini", (246, 246, 246), (26, 40, 84), (244, 140, 40), "black"),
    ("izakaya", "居酒屋 ほたる", "", "wood", (52, 34, 24), (244, 226, 196), (200, 40, 30), "mincho"),
    ("izakaya", "やきとり 鶴丸", "", "wood", (40, 26, 20), (250, 240, 220), (220, 60, 40), "mincho"),
    ("izakaya", "大衆酒場 ことぶき", "", "panel", (176, 30, 34), (255, 250, 236), (255, 214, 0), "heavy"),
    ("izakaya", "炉端 かもめ亭", "", "wood", (70, 46, 30), (245, 232, 205), (40, 40, 40), "mincho"),
    ("izakaya", "串焼 とんび", "", "panel", (24, 22, 22), (250, 250, 246), (200, 40, 30), "heavy"),
    ("cafe", "珈琲 くるみ", "COFFEE", "panel", (236, 226, 204), (84, 52, 32), (84, 52, 32), "mincho"),
    ("cafe", "ベーカリー こむぎ", "BAKERY", "panel", (246, 238, 222), (150, 84, 36), (150, 84, 36), "maru"),
    ("cafe", "喫茶 灯台", "", "panel", (96, 22, 40), (255, 236, 200), (240, 200, 90), "mincho"),
    ("cafe", "CAFE そらいろ", "", "panel", (30, 84, 66), (250, 248, 238), (250, 248, 238), "maru"),
    ("drug", "ドラッグ あおば", "薬・化粧品", "panel", (18, 70, 170), (255, 255, 255), (255, 255, 255), "black"),
    ("drug", "くすりの ひなた", "処方せん受付", "panel", (226, 52, 120), (255, 255, 255), (255, 240, 120), "black"),
    ("drug", "薬 ふくろう", "毎日営業", "panel", (10, 128, 72), (255, 255, 255), (255, 240, 150), "black"),
    ("food", "麺屋 そら", "", "panel", (22, 22, 24), (255, 255, 255), (255, 200, 40), "mincho"),
    ("food", "中華そば みなと", "", "panel", (250, 214, 30), (180, 20, 24), (20, 20, 20), "heavy"),
    ("food", "とんかつ まるやま", "", "panel", (242, 230, 200), (110, 40, 20), (180, 30, 30), "heavy"),
    ("food", "焼肉 ほむら", "", "panel", (22, 22, 24), (240, 180, 60), (200, 40, 30), "heavy"),
    ("food", "定食 こめや", "", "panel", (246, 244, 238), (30, 30, 30), (200, 30, 40), "heavy"),
    ("food", "そば処 ゆきの", "", "panel", (22, 34, 70), (250, 246, 236), (240, 200, 90), "mincho"),
    ("elegant", "時計・宝飾", "", "fine", (18, 18, 18), (214, 180, 110), (214, 180, 110), "mincho"),
    ("elegant", "GALERIE 画廊", "", "fine", (236, 232, 222), (40, 36, 30), (150, 120, 70), "mincho"),
    ("elegant", "BOUTIQUE ルーナ", "", "fine", (26, 26, 28), (236, 232, 222), (170, 170, 170), "light"),
    ("elegant", "洋食 銀杏亭", "", "fine", (110, 16, 40), (255, 236, 200), (240, 200, 90), "mincho"),
    ("old", "煎餅 たぬき屋", "", "wood", (60, 38, 24), (246, 230, 200), (40, 40, 40), "mincho"),
    ("old", "人形焼 こまち", "", "wood", (48, 30, 20), (250, 236, 210), (200, 40, 30), "mincho"),
    ("old", "甘味処 うさぎ", "", "panel", (238, 226, 196), (120, 30, 30), (120, 30, 30), "mincho"),
    ("old", "扇子 かざぐるま", "", "panel", (26, 40, 80), (246, 240, 226), (200, 170, 100), "mincho"),
    ("service", "美容室 リーフ", "", "panel", (246, 244, 238), (40, 110, 70), (40, 110, 70), "maru"),
    ("service", "いろは不動産", "賃貸・売買", "panel", (10, 120, 70), (255, 255, 255), (255, 240, 150), "heavy"),
    ("service", "クリーニング", "", "panel", (246, 246, 244), (20, 60, 150), (220, 40, 40), "heavy"),
]
FW, FH, FROW = 1024, 112, 128

VW, VH = 128, 512
HW, HH = 512, 128
BW, BH = 512, 256
SMALL = set("ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ")
ROTATE = set("ー〜～…—-()（）「」『』")


def vertical(draw, im, text, cx, top, bottom, width, key, fill, glow=None):
    """Sets text top to bottom in one column centred at cx, as large as fits between top and bottom."""
    chars = [c for c in text if c != " "]
    gaps = text.count(" ")
    n = len(chars) + gaps * 0.5
    size = min(width, (bottom - top) / max(n, 1) / 1.04)
    f = font(key, size)
    pitch = (bottom - top) / max(n, 1)
    pitch = min(pitch, size * 1.12)
    y = top + ((bottom - top) - pitch * n) / 2
    for c in text:
        if c == " ":
            y += pitch * 0.5
            continue
        cy = y + pitch / 2
        if c in ROTATE:
            # a long vowel mark or bracket runs along the column: draw it on its own and turn it
            tile = Image.new("L", (int(size * 1.4), int(size * 1.4)), 0)
            ImageDraw.Draw(tile).text((tile.width / 2, tile.height / 2), c, font=f, fill=255, anchor="mm")
            tile = tile.rotate(-90, resample=Image.BICUBIC)
            colour = Image.new(im.mode, tile.size, fill)
            im.paste(colour, (int(cx - tile.width / 2), int(cy - tile.height / 2)), tile)
        else:
            dx, dy = (size * 0.12, -size * 0.12) if c in SMALL else (0, 0)
            draw.text((cx + dx, cy + dy), c, font=f, fill=fill, anchor="mm")
        y += pitch


def neon(im, mask_draw_fn, colour, core=(255, 255, 255)):
    """Lettering drawn as glowing tubes: a soft halo in the colour under a bright core."""
    w, h = im.size
    m = Image.new("L", (w, h), 0)
    mask_draw_fn(ImageDraw.Draw(m), m)
    halo = m.filter(ImageFilter.GaussianBlur(w * 0.035))
    halo2 = m.filter(ImageFilter.GaussianBlur(w * 0.012))
    base = np.asarray(im).astype(np.float32)
    col = np.array(colour, np.float32)
    a1 = np.asarray(halo, np.float32)[..., None] / 255 * 0.9
    a2 = np.asarray(halo2, np.float32)[..., None] / 255
    out = base + col * a1 * 0.8
    out = out * (1 - a2) + col * a2
    tube = np.asarray(m, np.float32)[..., None] / 255
    hot = col * 0.55 + np.array(core, np.float32) * 0.45
    out = out * (1 - tube) + hot * tube
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB")


def frame(draw, w, h, colour, inset, width):
    draw.rectangle((inset, inset, w - 1 - inset, h - 1 - inset), outline=colour, width=int(width))


def vert_tile(entry, r):
    cat, label, name, pal, key = entry
    ground, ink, accent, style = PAL[pal]
    w, h = VW * S, VH * S
    im = Image.new("RGB", (w, h), ground)
    d = ImageDraw.Draw(im)
    pad = w * 0.12
    top = h * 0.05
    if label:
        n = len(label)
        if n <= 2 or label.isascii():
            # a short label across the top, under a rule
            f = font("goth" if key != "mincho" else "mincho", min(w * 0.3, (w - 2 * pad) / max(n, 1) * 1.0))
            d.text((w / 2, top + w * 0.2), label, font=f, fill=accent if style == "panel" else ink, anchor="mm")
            top += w * 0.44
        else:
            # a longer one: a small column of its own beside the name's
            top += w * 0.04
    bottom = h * 0.95
    if style == "neon":
        def mask(md, m):
            if label and len(label) > 2 and not label.isascii():
                vertical(md, m, label, w * 0.8, top, top + (bottom - top) * 0.55, w * 0.22, "goth", 200)
                vertical(md, m, name, w * 0.4, top, bottom, w * 0.52, key, 255)
            else:
                vertical(md, m, name, w / 2, top, bottom, w * 0.68, key, 255)
        im = neon(im, mask, ink)
        d = ImageDraw.Draw(im)
        frame(d, w, h, tuple(int(c * 0.6) for c in ink), w * 0.03, w * 0.025)
    else:
        if label and len(label) > 2 and not label.isascii():
            vertical(d, im, label, w * 0.8, top, top + (bottom - top) * 0.55, w * 0.22, "goth", accent)
            vertical(d, im, name, w * 0.4, top, bottom, w * 0.52, key, ink)
        else:
            vertical(d, im, name, w / 2, top, bottom, w * (0.6 if cat == "elegant" else 0.7), key, ink)
        if cat == "elegant":
            frame(d, w, h, accent, w * 0.06, w * 0.012)
        else:
            # the box's metal edge
            frame(d, w, h, (200, 200, 205) if sum(ground) < 300 else (120, 120, 125), 0, w * 0.035)
    return im.resize((VW, VH), Image.LANCZOS)


def fit(d, text, key, width, most):
    size = most
    while size > 8 and d.textlength(text, font=font(key, size)) > width:
        size *= 0.94
    return font(key, size)


def horz_tile(entry, r):
    cat, text, pal, key, small = entry
    ground, ink, accent, style = PAL[pal]
    w, h = HW * S, HH * S
    im = Image.new("RGB", (w, h), ground)
    d = ImageDraw.Draw(im)
    main_w = w * (0.74 if small else 0.9)
    cx = w * (0.42 if small else 0.5)
    f = fit(d, text, key, main_w, h * 0.6)
    if style == "neon":
        im = neon(im, lambda md, m: md.text((cx, h / 2), text, font=f, fill=255, anchor="mm"), ink)
        d = ImageDraw.Draw(im)
        if small:
            d.text((w * 0.9, h / 2), small, font=fit(d, small, "goth", w * 0.14, h * 0.3), fill=accent, anchor="mm")
        frame(d, w, h, tuple(int(c * 0.6) for c in ink), h * 0.06, h * 0.03)
    else:
        d.text((cx, h / 2), text, font=f, fill=ink, anchor="mm")
        if small:
            d.rectangle((w * 0.82, 0, w, h), fill=accent)
            d.text((w * 0.91, h / 2), small, font=fit(d, small, "goth", w * 0.15, h * 0.34), fill=ground if sum(accent) < 400 else (20, 20, 20), anchor="mm")
        frame(d, w, h, (200, 200, 205) if sum(ground) < 300 else (120, 120, 125), 0, h * 0.04)
    return im.resize((HW, HH), Image.LANCZOS)


def fascia_tile(entry, r):
    cat, text, small, look, ground, ink, accent, key = entry
    w, h = FW * S, FH * S
    im = Image.new("RGB", (w, h), ground)
    d = ImageDraw.Draw(im)
    if look == "wood":
        # boards laid along, a little uneven, with the grain running their length
        a = np.asarray(im, np.float32)
        yy = np.arange(h)[:, None] / h
        xx = np.arange(w)[None, :] / w
        grain = np.sin(yy * 90 + np.sin(xx * 7 + yy * 5) * 2.2) * 0.06 + np.sin(yy * 23 + xx * 3) * 0.04
        boards = (np.floor(yy * 3) % 2) * 0.05 - (np.abs(np.mod(yy * 3, 1) - 0.5) > 0.47) * 0.25
        a = a * (1 + grain + boards)[..., None]
        im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), "RGB")
        d = ImageDraw.Draw(im)
    tw = w * 0.44
    cx = w / 2
    if look == "konbini":
        # the bands of colour run the whole width, along the foot of the board
        d.rectangle((0, h * 0.72, w, h * 0.86), fill=ink)
        d.rectangle((0, h * 0.86, w, h * 0.94), fill=accent)
        f = fit(d, text, key, tw * (0.8 if small else 1.0), h * 0.5)
        d.text((cx - (tw * 0.1 if small else 0), h * 0.38), text, font=f, fill=ink, anchor="mm")
        if small:
            d.text((cx + tw * 0.46, h * 0.38), small, font=fit(d, small, "black", tw * 0.16, h * 0.34), fill=accent, anchor="mm")
    elif look == "fine":
        f = fit(d, text, key, tw * 0.9, h * 0.42)
        d.text((cx, h / 2), text, font=f, fill=ink, anchor="mm")
        d.rectangle((cx - tw * 0.52, h * 0.16, cx + tw * 0.52, h * 0.84), outline=accent, width=max(2, int(h * 0.025)))
    else:
        main = tw * (0.78 if small else 1.0)
        f = fit(d, text, key, main, h * (0.62 if look == "panel" else 0.58))
        x = cx - (tw * 0.11 if small else 0)
        if look == "wood":
            # carved: a dark line under the light letters
            d.text((x + h * 0.012, h / 2 + h * 0.016), text, font=f, fill=(20, 12, 8), anchor="mm")
        d.text((x, h / 2), text, font=f, fill=ink, anchor="mm")
        if small:
            d.text((cx + tw * 0.4, h / 2), small, font=fit(d, small, "goth", tw * 0.2, h * 0.3), fill=accent, anchor="mm")
    # a thin metal edge top and bottom (the ends are left open: the board runs on to the shop's width)
    edge = (200, 200, 205) if sum(ground) < 300 else (130, 130, 135)
    d.rectangle((0, 0, w, h * 0.03), fill=edge)
    d.rectangle((0, h * 0.97, w, h), fill=edge)
    return im.resize((FW, FH), Image.LANCZOS)


def fascia_atlas(r):
    fa = Image.new("RGB", (2048, 2048), (20, 20, 22))
    out = []
    pad = (FROW - FH) // 2
    for i, e in enumerate(FASCIA):
        t = fascia_tile(e, r)
        x, y = (i % 2) * FW, (i // 2) * FROW
        fa.paste(t, (x, y + pad))
        # the edge rows repeated into the padding
        fa.paste(t.crop((0, 0, FW, 1)).resize((FW, pad)), (x, y))
        fa.paste(t.crop((0, FH - 1, FW, FH)).resize((FW, pad)), (x, y + pad + FH))
        out.append({"f": i, "rect": [x, y + pad, FW, FH], "cat": e[0], "text": e[1], "mean": mean(t)})
    return fa, out


def bill_tile(entry, r):
    cat, head, sub, maker, pal = entry
    ground, ink, accent, style = PAL[pal]
    w, h = BW * S, BH * S
    # a soft two-tone ground, a shape for a picture, the headline, a line under it, the maker's name
    top = np.array(ground, np.float32)
    hsv = colorsys.rgb_to_hsv(*(top / 255))
    other = np.array(colorsys.hsv_to_rgb(hsv[0], hsv[1] * 0.8, max(hsv[2] * 0.72, 0.1)), np.float32) * 255
    yy, xx = np.mgrid[0:h, 0:w] / np.array([h, w], np.float32)[:, None, None]
    t = np.clip(xx * 0.7 + yy * 0.3, 0, 1)[..., None]
    im = Image.fromarray((top * (1 - t) + other * t).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(im)
    kind = r.random()
    px, py, pr = w * 0.84, h * 0.46, h * 0.26
    if kind < 0.33:
        d.ellipse((px - pr, py - pr, px + pr, py + pr), fill=accent)
    elif kind < 0.66:
        d.rounded_rectangle((px - pr * 0.55, py - pr, px + pr * 0.55, py + pr), radius=pr * 0.2, fill=accent)
        d.rectangle((px - pr * 0.55, py - pr * 0.2, px + pr * 0.55, py + pr * 0.3), fill=ink)
    else:
        pts = [(px + pr * math.cos(a * math.pi / 8) * (1 if a % 2 else 0.6), py + pr * math.sin(a * math.pi / 8) * (1 if a % 2 else 0.6)) for a in range(16)]
        d.polygon(pts, fill=accent)
    f = fit(d, head, "black" if pal not in ("ivory", "white") else "mincho", w * 0.6, h * 0.22)
    d.text((w * 0.06, h * 0.36), head, font=f, fill=ink, anchor="lm")
    d.rectangle((w * 0.06, h * 0.52, w * 0.3, h * 0.53), fill=ink)
    d.text((w * 0.06, h * 0.64), sub, font=fit(d, sub, "goth", w * 0.6, h * 0.1), fill=ink, anchor="lm")
    d.text((w * 0.06, h * 0.86), maker, font=fit(d, maker, "goth", w * 0.4, h * 0.075), fill=ink, anchor="lm")
    frame(d, w, h, (60, 60, 64), 0, h * 0.02)
    return im.resize((BW, BH), Image.LANCZOS)


# ---------------------------------------------------------------- what the big screens play
# Adverts made for a big LED screen: one product, one bold line, a strong colour field. All made up.
# (headline, subline, maker, ground top, ground bottom, ink, accent, picture)
SCREEN = [
    ("はじけるレモン", "強炭酸 新発売", "あおぞら飲料", (18, 92, 200), (8, 30, 90), (255, 255, 255), (255, 226, 40), "bottle"),
    ("雷鳴エナジー", "一本で、もうひと頑張り。", "らいめい飲料", (14, 14, 18), (30, 40, 10), (190, 255, 60), (255, 255, 255), "can"),
    ("ルミナ L7", "夜景が、撮れる。", "ルミナ電機", (40, 20, 90), (8, 10, 40), (255, 255, 255), (120, 200, 255), "phone"),
    ("ツバメ ランナー2", "軽さは、速さだ。", "ツバメスポーツ", (255, 120, 30), (220, 40, 40), (255, 255, 255), (20, 20, 30), "shoe"),
    ("映画『星くずの港』", "12月20日 全国公開", "灯映画社", (10, 18, 60), (2, 4, 16), (255, 236, 190), (255, 210, 120), "moon"),
    ("キレ泡 生", "冬だけの、うまさ。", "やまびこ麦酒", (120, 50, 6), (30, 12, 2), (255, 240, 210), (255, 190, 40), "glass"),
    ("しずく美容液", "うるおい、朝まで。", "みなも化粧品", (255, 236, 242), (240, 190, 210), (150, 40, 90), (255, 255, 255), "drop"),
    ("ソラトブネコ", "新作ゲーム 配信開始", "ねこじゃらしゲームス", (255, 80, 160), (40, 200, 220), (255, 255, 255), (255, 240, 80), "cat"),
    ("ミチカ EV", "走るたび、静かに。", "みちか自動車", (200, 214, 222), (90, 110, 124), (16, 30, 44), (0, 170, 170), "car"),
    ("ほしのね LIVE 2027", "全国ツアー チケット発売中", "ほしのね音楽事務所", (70, 20, 120), (10, 4, 30), (255, 255, 255), (255, 120, 220), "beams"),
    ("WINTER SALE", "最大50%OFF  1月3日から", "ハコニワ百貨", (210, 20, 40), (140, 8, 24), (255, 255, 255), (255, 230, 120), "sale"),
    ("こはく珈琲", "朝の一杯、ブラック。", "こはく珈琲", (60, 32, 18), (20, 10, 6), (255, 232, 200), (230, 160, 70), "cup"),
    ("とろけるショコラ", "冬季限定", "くるみ製菓", (70, 30, 18), (30, 10, 6), (255, 220, 150), (210, 160, 70), "bar"),
    ("ゆきだまアイス", "新・いちご味", "ゆきだま乳業", (255, 200, 220), (170, 220, 255), (200, 30, 80), (255, 255, 255), "ice"),
    ("とどけっこ", "ごはん、30分で届く。", "とどけっこ", (20, 170, 90), (6, 100, 60), (255, 255, 255), (255, 240, 90), "bag"),
    ("沖縄へ、ひとっとび。", "冬の空旅 早割", "ソラノ航空", (70, 170, 255), (20, 80, 190), (255, 255, 255), (255, 230, 90), "plane"),
    ("オトハ", "音に、包まれる。 ワイヤレスイヤホン", "ルミナ電機", (12, 12, 14), (40, 40, 48), (255, 255, 255), (120, 220, 255), "buds"),
    ("やさいの力", "毎朝、コップ一杯。", "はたけ飲料", (255, 140, 20), (220, 60, 20), (255, 255, 255), (90, 200, 60), "carton"),
    ("おいしい、にゃー。", "キャットフード ふわり", "ふわりペットフード", (255, 220, 120), (250, 160, 70), (90, 40, 10), (255, 255, 255), "paw"),
    ("しろがね高原", "スキー場 今季オープン", "しろがね高原リゾート", (130, 200, 255), (230, 245, 255), (10, 40, 100), (255, 255, 255), "snow"),
]
# portrait screens: these six again, set upright (indices into SCREEN)
PORTRAIT = [0, 2, 9, 6, 3, 4]
# Ginza's lit brand facades: a quiet name strip (name set vertically, small Latin under it)
BRAND = [
    ("月白", "GEPPAKU", (236, 232, 222), (60, 52, 40)),
    ("灯屋", "AKARIYA", (20, 18, 16), (226, 196, 130)),
    ("銀杏堂", "ICHODO", (244, 240, 230), (120, 96, 50)),
    ("瑠璃", "RURI", (16, 26, 56), (220, 226, 240)),
    # (these four have only the horizontal plate, see brand_plate)
    ("白漣", "HAKUREN", (246, 246, 244), (40, 44, 52)),
    ("金糸", "KINSHI", (28, 22, 14), (214, 178, 104)),
    ("汐", "USHIO", (226, 232, 236), (70, 86, 104)),
    ("黄昏舎", "TASOGARE", (52, 30, 14), (236, 196, 128)),
]
# a horizontal name plate for each brand (the top of its facade, and over its door), 384 x 76, in two rows of
# four under the portrait screens: x = (j % 4) * 384, y = 5 * SH + PH + (j // 4) * 76
BW, BH = 384, 76
SW, SH = 512, 288
PW, PH = 256, 456
GW, GH = 128, 608


def ground(w, h, top, bottom, kind=0):
    yy, xx = np.mgrid[0:h, 0:w] / np.array([h, w], np.float32)[:, None, None]
    t = np.clip(yy * 0.75 + xx * 0.25, 0, 1)[..., None] if kind == 0 else np.clip(np.hypot(xx - 0.7, yy - 0.45) * 1.3, 0, 1)[..., None]
    a, b = np.array(top, np.float32), np.array(bottom, np.float32)
    return Image.fromarray((a * (1 - t) + b * t).astype(np.uint8), "RGB")


def picture(d, im, kind, cx, cy, s, ink, accent, r):
    """A product, drawn plainly and big: s is about its height."""
    if kind == "bottle":
        w = s * 0.32
        d.rounded_rectangle((cx - w / 2, cy - s * 0.28, cx + w / 2, cy + s * 0.5), radius=w * 0.3, fill=(230, 250, 255))
        d.polygon([(cx - w / 2, cy - s * 0.2), (cx - w * 0.18, cy - s * 0.4), (cx + w * 0.18, cy - s * 0.4), (cx + w / 2, cy - s * 0.2)], fill=(230, 250, 255))
        d.rectangle((cx - w * 0.2, cy - s * 0.5, cx + w * 0.2, cy - s * 0.4), fill=accent)
        d.rectangle((cx - w / 2, cy, cx + w / 2, cy + s * 0.24), fill=accent)
        d.ellipse((cx - w * 0.3, cy + s * 0.03, cx + w * 0.3, cy + s * 0.21), fill=(250, 250, 240))
        for i in range(14):
            bx, by, br = cx + (r.random() - 0.5) * s * 1.3, cy + (r.random() - 0.5) * s, s * (0.012 + 0.03 * r.random())
            d.ellipse((bx - br, by - br, bx + br, by + br), outline=(255, 255, 255), width=max(2, int(s * 0.008)))
    elif kind == "can":
        w = s * 0.4
        d.rectangle((cx - w / 2, cy - s * 0.42, cx + w / 2, cy + s * 0.42), fill=(40, 44, 40))
        d.ellipse((cx - w / 2, cy - s * 0.48, cx + w / 2, cy - s * 0.36), fill=(170, 175, 170))
        d.ellipse((cx - w / 2, cy + s * 0.36, cx + w / 2, cy + s * 0.48), fill=(40, 44, 40))
        bolt = [(cx + w * 0.1, cy - s * 0.32), (cx - w * 0.3, cy + s * 0.04), (cx - w * 0.02, cy + s * 0.04), (cx - w * 0.14, cy + s * 0.34), (cx + w * 0.3, cy - s * 0.06), (cx + w * 0.02, cy - s * 0.06)]
        d.polygon(bolt, fill=ink)
        d.rectangle((cx + w * 0.3, cy - s * 0.4, cx + w * 0.42, cy + s * 0.4), fill=(90, 96, 90))
    elif kind == "phone":
        w = s * 0.46
        d.rounded_rectangle((cx - w / 2, cy - s / 2, cx + w / 2, cy + s / 2), radius=w * 0.14, fill=(20, 20, 26))
        scr = ground(int(w * 0.86), int(s * 0.9), (60, 40, 140), (255, 120, 80))
        sd = ImageDraw.Draw(scr)
        for i in range(9):
            hx = scr.width * (0.05 + 0.1 * i)
            hh = scr.height * (0.25 + 0.35 * r.random())
            sd.rectangle((hx, scr.height - hh, hx + scr.width * 0.08, scr.height), fill=(20, 16, 40))
            for k in range(int(hh / 12)):
                if r.random() < 0.5:
                    sd.rectangle((hx + 3, scr.height - hh + 6 + k * 12, hx + 7, scr.height - hh + 10 + k * 12), fill=(255, 220, 140))
        im.paste(scr, (int(cx - scr.width / 2), int(cy - scr.height / 2)))
    elif kind == "shoe":
        u = s / 150
        sole = [(cx - 60 * u, cy + 18 * u), (cx + 62 * u, cy + 18 * u), (cx + 66 * u, cy + 6 * u), (cx - 58 * u, cy + 4 * u)]
        upper = [(cx - 58 * u, cy + 6 * u), (cx - 54 * u, cy - 26 * u), (cx - 30 * u, cy - 30 * u), (cx - 8 * u, cy - 14 * u), (cx + 30 * u, cy - 6 * u), (cx + 62 * u, cy + 4 * u)]
        d.polygon(upper, fill=(250, 250, 250))
        d.polygon(sole, fill=accent)
        d.line([(cx - 40 * u, cy - 6 * u), (cx + 20 * u, cy + 2 * u)], fill=(255, 120, 30), width=int(6 * u))
        for k in range(3):
            d.line([(cx - 96 * u - k * 8 * u, cy - 10 * u + k * 10 * u), (cx - 70 * u - k * 6 * u, cy - 10 * u + k * 10 * u)], fill=(255, 255, 255), width=int(3 * u))
    elif kind == "moon":
        d.ellipse((cx - s * 0.36, cy - s * 0.36, cx + s * 0.36, cy + s * 0.36), fill=(255, 236, 190))
        d.ellipse((cx - s * 0.2, cy - s * 0.44, cx + s * 0.5, cy + s * 0.3), fill=(14, 22, 66))
        for i in range(60):
            x, y = r.random() * im.width, r.random() * im.height * 0.8
            k = 1 + 2 * r.random()
            d.ellipse((x - k, y - k, x + k, y + k), fill=(255, 250, 230))
        d.polygon([(0, im.height), (im.width * 0.3, im.height * 0.82), (im.width * 0.55, im.height * 0.9), (im.width, im.height * 0.78), (im.width, im.height)], fill=(4, 6, 20))
    elif kind == "glass":
        w = s * 0.36
        d.polygon([(cx - w / 2, cy - s * 0.38), (cx + w / 2, cy - s * 0.38), (cx + w * 0.4, cy + s * 0.46), (cx - w * 0.4, cy + s * 0.46)], fill=(240, 170, 30))
        d.rectangle((cx - w / 2, cy - s * 0.5, cx + w / 2, cy - s * 0.32), fill=(255, 250, 235))
        for i in range(10):
            bx, by, br = cx + (r.random() - 0.5) * w * 0.7, cy + (r.random() - 0.2) * s * 0.6, s * 0.01
            d.ellipse((bx - br, by - br, bx + br, by + br), fill=(255, 230, 140))
    elif kind == "drop":
        d.ellipse((cx - s * 0.3, cy - s * 0.1, cx + s * 0.3, cy + s * 0.5), fill=(255, 255, 255))
        d.polygon([(cx - s * 0.27, cy + s * 0.08), (cx, cy - s * 0.5), (cx + s * 0.27, cy + s * 0.08)], fill=(255, 255, 255))
        d.ellipse((cx - s * 0.16, cy + s * 0.05, cx - s * 0.04, cy + s * 0.25), fill=(255, 210, 230))
    elif kind == "cat":
        u = s / 100
        d.ellipse((cx - 40 * u, cy - 20 * u, cx + 40 * u, cy + 50 * u), fill=(30, 20, 40))
        d.ellipse((cx - 30 * u, cy - 50 * u, cx + 30 * u, cy + 4 * u), fill=(30, 20, 40))
        d.polygon([(cx - 28 * u, cy - 30 * u), (cx - 24 * u, cy - 62 * u), (cx - 8 * u, cy - 46 * u)], fill=(30, 20, 40))
        d.polygon([(cx + 28 * u, cy - 30 * u), (cx + 24 * u, cy - 62 * u), (cx + 8 * u, cy - 46 * u)], fill=(30, 20, 40))
        d.ellipse((cx - 16 * u, cy - 28 * u, cx - 6 * u, cy - 18 * u), fill=accent)
        d.ellipse((cx + 6 * u, cy - 28 * u, cx + 16 * u, cy - 18 * u), fill=accent)
        d.polygon([(cx - 40 * u, cy + 10 * u), (cx - 66 * u, cy - 22 * u), (cx - 62 * u, cy + 20 * u)], fill=(255, 255, 255))
        d.polygon([(cx + 40 * u, cy + 10 * u), (cx + 66 * u, cy - 22 * u), (cx + 62 * u, cy + 20 * u)], fill=(255, 255, 255))
    elif kind == "car":
        u = s / 150
        d.rounded_rectangle((cx - 80 * u, cy - 4 * u, cx + 80 * u, cy + 26 * u), radius=10 * u, fill=(240, 244, 246))
        d.polygon([(cx - 50 * u, cy - 2 * u), (cx - 24 * u, cy - 30 * u), (cx + 34 * u, cy - 30 * u), (cx + 60 * u, cy - 2 * u)], fill=(240, 244, 246))
        d.polygon([(cx - 42 * u, cy - 4 * u), (cx - 20 * u, cy - 24 * u), (cx + 4 * u, cy - 24 * u), (cx + 4 * u, cy - 4 * u)], fill=(60, 90, 110))
        d.polygon([(cx + 10 * u, cy - 4 * u), (cx + 10 * u, cy - 24 * u), (cx + 30 * u, cy - 24 * u), (cx + 50 * u, cy - 4 * u)], fill=(60, 90, 110))
        for wx in (-50, 50):
            d.ellipse((cx + (wx - 16) * u, cy + 10 * u, cx + (wx + 16) * u, cy + 42 * u), fill=(20, 24, 28))
            d.ellipse((cx + (wx - 7) * u, cy + 19 * u, cx + (wx + 7) * u, cy + 33 * u), fill=(170, 180, 186))
        d.line([(cx - 76 * u, cy + 8 * u), (cx + 76 * u, cy + 8 * u)], fill=accent, width=int(3 * u))
    elif kind == "beams":
        for k in range(7):
            a = -0.9 + k * 0.3
            x2 = cx + math.sin(a) * s * 2
            d.polygon([(cx, cy + s * 0.6), (x2 - s * 0.12, cy - s * 1.2), (x2 + s * 0.12, cy - s * 1.2)], fill=tuple(int(c * 0.5 + 40) for c in accent))
        d.ellipse((cx - s * 0.1, cy + s * 0.4, cx + s * 0.1, cy + s * 0.6), fill=(255, 255, 255))
        d.rectangle((0, im.height * 0.86, im.width, im.height), fill=(6, 2, 14))
        for i in range(40):
            x = r.random() * im.width
            d.ellipse((x - 8, im.height * 0.84 - 8 * r.random(), x + 8, im.height * 0.84 + 10), fill=(6, 2, 14))
    elif kind == "sale":
        f = font("black", s * 0.62)
        d.text((cx, cy), "50", font=f, fill=accent, anchor="mm")
        d.text((cx + s * 0.62, cy + s * 0.12), "%", font=font("black", s * 0.3), fill=accent, anchor="mm")
        for k in range(10):
            d.line([(k * im.width / 10 - im.height, im.height), (k * im.width / 10, 0)], fill=(230, 40, 60), width=int(s * 0.03))
        f = font("black", s * 0.62)
        d.text((cx, cy), "50", font=f, fill=accent, anchor="mm")
    elif kind == "cup":
        w = s * 0.5
        d.polygon([(cx - w / 2, cy - s * 0.3), (cx + w / 2, cy - s * 0.3), (cx + w * 0.38, cy + s * 0.42), (cx - w * 0.38, cy + s * 0.42)], fill=(250, 244, 230))
        d.rectangle((cx - w * 0.55, cy - s * 0.4, cx + w * 0.55, cy - s * 0.3), fill=(60, 34, 20))
        d.rectangle((cx - w * 0.45, cy - s * 0.04, cx + w * 0.45, cy + s * 0.16), fill=accent)
        for k in range(3):
            x = cx - w * 0.25 + k * w * 0.25
            d.arc((x - s * 0.05, cy - s * 0.7, x + s * 0.05, cy - s * 0.45), 100, 260, fill=(255, 240, 220), width=int(s * 0.015))
    elif kind == "bar":
        u = s / 100
        d.polygon([(cx - 60 * u, cy - 10 * u), (cx + 40 * u, cy - 40 * u), (cx + 64 * u, cy + 8 * u), (cx - 36 * u, cy + 38 * u)], fill=(90, 46, 26))
        for i in range(4):
            for j in range(2):
                x0, y0 = cx - 52 * u + i * 26 * u, cy - 8 * u + j * 22 * u - i * 7 * u
                d.polygon([(x0, y0), (x0 + 22 * u, y0 - 7 * u), (x0 + 28 * u, y0 + 11 * u), (x0 + 6 * u, y0 + 18 * u)], fill=(120, 64, 36))
        d.polygon([(cx - 60 * u, cy - 10 * u), (cx - 20 * u, cy - 22 * u), (cx + 4 * u, cy + 26 * u), (cx - 36 * u, cy + 38 * u)], fill=accent)
    elif kind == "ice":
        d.polygon([(cx - s * 0.18, cy), (cx + s * 0.18, cy), (cx, cy + s * 0.5)], fill=(220, 170, 100))
        d.ellipse((cx - s * 0.22, cy - s * 0.3, cx + s * 0.22, cy + s * 0.08), fill=(255, 150, 180))
        d.ellipse((cx - s * 0.18, cy - s * 0.52, cx + s * 0.18, cy - s * 0.18), fill=(255, 255, 255))
        d.ellipse((cx - s * 0.05, cy - s * 0.6, cx + s * 0.05, cy - s * 0.5), fill=(230, 30, 60))
    elif kind == "bag":
        w = s * 0.5
        d.rounded_rectangle((cx - w / 2, cy - s * 0.3, cx + w / 2, cy + s * 0.4), radius=s * 0.05, fill=(255, 255, 255))
        d.arc((cx - w * 0.25, cy - s * 0.5, cx + w * 0.25, cy - s * 0.1), 180, 360, fill=(255, 255, 255), width=int(s * 0.04))
        d.ellipse((cx - s * 0.1, cy - s * 0.05, cx + s * 0.1, cy + s * 0.15), fill=accent)
        for k in range(3):
            d.line([(cx - w * 0.85 - k * s * 0.04, cy - s * 0.1 + k * s * 0.12), (cx - w * 0.6 - k * s * 0.02, cy - s * 0.1 + k * s * 0.12)], fill=(255, 255, 255), width=int(s * 0.025))
    elif kind == "plane":
        u = s / 100
        d.polygon([(cx - 70 * u, cy + 6 * u), (cx + 60 * u, cy - 6 * u), (cx + 76 * u, cy), (cx + 60 * u, cy + 6 * u), (cx - 60 * u, cy + 14 * u)], fill=(255, 255, 255))
        d.polygon([(cx - 4 * u, cy + 2 * u), (cx - 30 * u, cy + 50 * u), (cx - 16 * u, cy + 50 * u), (cx + 24 * u, cy + 2 * u)], fill=(255, 255, 255))
        d.polygon([(cx - 56 * u, cy + 8 * u), (cx - 70 * u, cy - 24 * u), (cx - 60 * u, cy - 24 * u), (cx - 40 * u, cy + 6 * u)], fill=accent)
        for k in range(5):
            x = im.width * (0.66 + 0.3 * r.random())
            y = r.random() * im.height * 0.3
            d.ellipse((x - 60, y - 14, x + 60, y + 14), fill=(255, 255, 255))
    elif kind == "buds":
        for sx in (-1, 1):
            x = cx + sx * s * 0.2
            d.ellipse((x - s * 0.14, cy - s * 0.22, x + s * 0.14, cy + s * 0.06), fill=(250, 250, 250))
            d.rounded_rectangle((x - s * 0.04, cy - s * 0.02, x + s * 0.04, cy + s * 0.34), radius=s * 0.04, fill=(250, 250, 250))
        for k in range(4):
            rr = s * (0.5 + 0.18 * k)
            d.arc((cx - rr, cy - rr * 0.8, cx + rr, cy + rr * 0.8), 200, 340, fill=accent, width=max(2, int(s * 0.012)))
    elif kind == "carton":
        w = s * 0.4
        d.rectangle((cx - w / 2, cy - s * 0.3, cx + w / 2, cy + s * 0.45), fill=(255, 255, 255))
        d.polygon([(cx - w / 2, cy - s * 0.3), (cx, cy - s * 0.48), (cx + w / 2, cy - s * 0.3)], fill=(240, 240, 240))
        d.ellipse((cx - w * 0.32, cy - s * 0.08, cx + w * 0.32, cy + s * 0.28), fill=(255, 120, 20))
        d.polygon([(cx, cy - s * 0.08), (cx - w * 0.2, cy - s * 0.22), (cx + w * 0.05, cy - s * 0.12)], fill=accent)
    elif kind == "paw":
        def paw(x, y, k):
            d.ellipse((x - k, y - k * 0.6, x + k, y + k * 0.9), fill=(255, 255, 255))
            for a in (-0.9, -0.3, 0.3, 0.9):
                tx, ty = x + math.sin(a) * k * 1.3, y - math.cos(a) * k * 1.2
                d.ellipse((tx - k * 0.32, ty - k * 0.38, tx + k * 0.32, ty + k * 0.38), fill=(255, 255, 255))
        paw(cx, cy, s * 0.22)
        paw(cx - s * 0.3, cy + s * 0.42, s * 0.08)
        paw(cx + s * 0.45, cy - s * 0.35, s * 0.08)
    elif kind == "snow":
        d.polygon([(0, im.height), (im.width * 0.25, im.height * 0.45), (im.width * 0.45, im.height * 0.7), (im.width * 0.7, im.height * 0.35), (im.width, im.height * 0.75), (im.width, im.height)], fill=(255, 255, 255))
        d.polygon([(im.width * 0.62, im.height * 0.48), (im.width * 0.7, im.height * 0.35), (im.width * 0.78, im.height * 0.47)], fill=(200, 225, 255))
        for i in range(50):
            x, y, k = r.random() * im.width, r.random() * im.height, 2 + 4 * r.random()
            d.ellipse((x - k, y - k, x + k, y + k), fill=(255, 255, 255))


def screen_tile(e, r, portrait=False):
    head, sub, maker, top, bottom, ink, accent, pic = e
    w, h = (PW, PH) if portrait else (SW, SH)
    w, h = w * S, h * S
    im = ground(w, h, top, bottom, 1 if pic in ("phone", "drop", "buds", "moon") else 0)
    d = ImageDraw.Draw(im)
    # a big soft shape behind the product, so it reads from a long way off
    if pic not in ("moon", "beams", "snow", "sale"):
        cx, cy, rr = (w * 0.5, h * 0.38, w * 0.42) if portrait else (w * 0.74, h * 0.5, h * 0.44)
        glow = Image.new("L", (w, h), 0)
        ImageDraw.Draw(glow).ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=90)
        glow = glow.filter(ImageFilter.GaussianBlur(rr * 0.25))
        im = Image.composite(Image.new("RGB", (w, h), tuple(min(255, int(c * 0.6 + 100)) for c in accent)), im, glow)
        d = ImageDraw.Draw(im)
    heavy = "mincho" if pic in ("moon", "drop") else "black"
    if portrait:
        picture(d, im, pic, w * 0.5, h * 0.36, w * 0.75, ink, accent, r)
        f = fit(d, head, heavy, w * 0.88, h * 0.1)
        d.text((w * 0.5, h * 0.7), head, font=f, fill=ink, anchor="mm")
        d.text((w * 0.5, h * 0.79), sub, font=fit(d, sub, "goth", w * 0.86, h * 0.045), fill=ink, anchor="mm")
        d.rectangle((0, h * 0.88, w, h), fill=tuple(int(c * 0.85) for c in bottom))
        d.text((w * 0.5, h * 0.94), maker, font=fit(d, maker, "goth", w * 0.8, h * 0.035), fill=ink, anchor="mm")
    else:
        if pic in ("moon", "beams", "snow", "sale"):
            picture(d, im, pic, w * 0.74, h * 0.48, h * 0.62, ink, accent, r)
        else:
            picture(d, im, pic, w * 0.77, h * 0.5, h * 0.66, ink, accent, r)
        f = fit(d, head, heavy, w * 0.5, h * 0.2)
        d.text((w * 0.05, h * 0.38), head, font=f, fill=ink, anchor="lm")
        d.rectangle((w * 0.05, h * 0.53, w * 0.18, h * 0.545), fill=accent)
        d.text((w * 0.05, h * 0.65), sub, font=fit(d, sub, "heavy", w * 0.48, h * 0.075), fill=ink, anchor="lm")
        d.text((w * 0.05, h * 0.87), maker, font=fit(d, maker, "goth", w * 0.4, h * 0.055), fill=ink, anchor="lm")
    return im.resize((w // S, h // S), Image.LANCZOS)


def brand_tile(e):
    name, latin, bg, ink = e
    w, h = GW * S, GH * S
    im = Image.new("RGB", (w, h), bg)
    d = ImageDraw.Draw(im)
    vertical(d, im, name, w / 2, h * 0.08, h * 0.78, w * 0.62, "mincho", ink)
    d.rectangle((w * 0.3, h * 0.82, w * 0.7, h * 0.823), fill=ink)
    d.text((w / 2, h * 0.88), latin, font=fit(d, latin, "light", w * 0.84, w * 0.17), fill=ink, anchor="mm")
    return im.resize((GW, GH), Image.LANCZOS)


def brand_plate(e):
    name, latin, bg, ink = e
    w, h = BW * S, BH * S
    im = Image.new("RGB", (w, h), bg)
    d = ImageDraw.Draw(im)
    d.text((w * 0.08, h * 0.52), name, font=fit(d, name, "mincho", w * 0.38, h * 0.62), fill=ink, anchor="lm")
    d.rectangle((w * 0.5, h * 0.3, w * 0.502, h * 0.7), fill=ink)
    d.text((w * 0.56, h * 0.53), latin, font=fit(d, latin, "light", w * 0.4, h * 0.36), fill=ink, anchor="lm")
    return im.resize((BW, BH), Image.LANCZOS)


def screens_atlas(r):
    sa = Image.new("RGB", (2048, 2048), (10, 10, 12))
    out = []
    for i, e in enumerate(SCREEN):
        t = screen_tile(e, r)
        x, y = (i % 4) * SW, (i // 4) * SH
        sa.paste(t, (x, y))
        out.append({"s": i, "rect": [x, y, SW, SH], "text": e[0] + " / " + e[1] + " / " + e[2], "mean": mean(t)})
    for j, k in enumerate(PORTRAIT):
        t = screen_tile(SCREEN[k], r, portrait=True)
        x, y = j * PW, 5 * SH
        sa.paste(t, (x, y))
        out.append({"p": j, "rect": [x, y, PW, PH], "text": SCREEN[k][0], "mean": mean(t)})
    for j, e in enumerate(BRAND):
        t = brand_plate(e)
        x, y = (j % 4) * BW, 5 * SH + PH + (j // 4) * BH
        sa.paste(t, (x, y))
        out.append({"gp": j, "rect": [x, y, BW, BH], "text": e[0] + " " + e[1], "mean": mean(t)})
    for j, e in enumerate(BRAND[:4]):
        t = brand_tile(e)
        x, y = 6 * PW + j * GW, 5 * SH
        sa.paste(t, (x, y))
        out.append({"g": j, "rect": [x, y, GW, GH], "text": e[0] + " " + e[1], "mean": mean(t)})
    return sa, out


def mean(im):
    a = np.asarray(im, np.float32) / 255
    return [round(float(v), 3) for v in a.reshape(-1, 3).mean(0)]


def write_fascia(out_dir):
    fa, fascia = fascia_atlas(random.Random(5))
    assert len(FASCIA) == 32
    fa.save(os.path.join(out_dir, "signs-f.png"), optimize=True)
    with open(os.path.join(out_dir, "signs-f.json"), "w") as f:
        json.dump({"atlas": "signs-f.png", "size": 2048, "row": FROW, "tiles": fascia}, f, ensure_ascii=False, indent=0)
    print(f"{len(fascia)} shop-front name boards -> {out_dir}/signs-f.png")
    return fa


def main(out_dir, preview):
    os.makedirs(out_dir, exist_ok=True)
    r = random.Random(23)
    assert len(VERT) <= 64 and len(HORZ) <= 32 and len(BILL) <= 16
    tiles = []
    va = Image.new("RGB", (2048, 2048), (20, 20, 22))
    for i, e in enumerate(VERT):
        t = vert_tile(e, r)
        x, y = (i % 16) * VW, (i // 16) * VH
        va.paste(t, (x, y))
        tiles.append({"i": i, "atlas": 0, "rect": [x, y, VW, VH], "kind": "v", "cat": e[0], "text": (e[1] + " " + e[2]).strip(), "pal": e[3], "mean": mean(t)})
    ha = Image.new("RGB", (2048, 2048), (20, 20, 22))
    for i, e in enumerate(HORZ):
        t = horz_tile(e, r)
        x, y = (i % 4) * HW, (i // 4) * HH
        ha.paste(t, (x, y))
        tiles.append({"i": 64 + i, "atlas": 1, "rect": [x, y, HW, HH], "kind": "h", "cat": e[0], "text": e[1], "pal": e[2], "mean": mean(t)})
    for i, e in enumerate(BILL):
        t = bill_tile(e, r)
        x, y = (i % 4) * BW, 1024 + (i // 4) * BH
        ha.paste(t, (x, y))
        tiles.append({"i": 96 + i, "atlas": 1, "rect": [x, y, BW, BH], "kind": "b", "cat": e[0], "text": e[1] + " / " + e[2] + " / " + e[3], "pal": e[4], "mean": mean(t)})
    sa, screens = screens_atlas(random.Random(7))
    fa = write_fascia(out_dir)
    sa.save(os.path.join(out_dir, "signs-s.png"), optimize=True)
    va.save(os.path.join(out_dir, "signs-v.png"), optimize=True)
    ha.save(os.path.join(out_dir, "signs-h.png"), optimize=True)
    with open(os.path.join(out_dir, "signs.json"), "w") as f:
        json.dump({"atlases": ["signs-v.png", "signs-h.png"], "size": 2048, "tiles": tiles, "screenAtlas": "signs-s.png", "screens": screens}, f, ensure_ascii=False, indent=0)
    if preview:
        for name, im in (("signs-v", va), ("signs-h", ha), ("signs-s", sa), ("signs-f", fa)):
            im.resize((1024, 1024), Image.LANCZOS).save(preview + "/" + name + "-preview.jpg", quality=88)
    print(f"{len(tiles)} tiles ({len(VERT)} vertical, {len(HORZ)} horizontal, {len(BILL)} billboards), {len(screens)} screen pictures -> {out_dir}")


args = [a for a in sys.argv[1:]]
prev = None
if "--preview" in args:
    prev = args[args.index("--preview") + 1]
if "--fascia" in args:
    # only the shop fronts' name boards (signs-f.png, signs-f.json); the other atlases are left as they are
    fa = write_fascia("public/signs")
    if prev:
        fa.resize((1024, 1024), Image.LANCZOS).save(prev + "/signs-f-preview.jpg", quality=88)
else:
    main("public/signs", prev)
