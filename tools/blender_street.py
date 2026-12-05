# Ground-level detail for the Cycles renders: the street furniture, pavements, open lots, road paint and the
# trains of src/street-furniture.js, src/street-ground.js and src/trains.js, as exported by
# tools/export-blender.mjs (meshes street_*, export/street/atlas.png, export/trains.glb, scene.json "street").
#
# The browser draws these with GLSL (PAVEMENT_GLSL, LOT_GLSL, the paint shader, streetMaterial, and the
# MARKS block's road life in src/shaders.js); here the same formulas are rebuilt as shader nodes with the
# expression helpers of blender_facade (E: arithmetic on sockets adds Math nodes). Differences, on purpose:
#   - GLSL hash21 / vnoise become Blender's White Noise / Noise texture: same kind of pattern, other values.
#   - fwidth() (the pixel's footprint) is estimated from the distance to the camera (PIXEL radians a pixel),
#     which is right looking down and a little sharp at grazing angles.
# blender_scene.py sets the module globals below before calling anything here.
#
# WRITTEN WITHOUT RUNNING BLENDER (2026-11-27): every function here is unverified until the next rental.

import math
import os

import bpy

import blender_facade as F
from blender_facade import E, op, fract, floor, absf, mn, mx, mix, smooth, hash2, noise2, cmix, cscale, cadd, put

ARGS = None          # blender_scene's parsed arguments
ROOT = "."           # the export folder (city.glb, scene.json, street/atlas.png)
DATA = {}            # scene.json
LOG = print
PIXEL = 0.0008       # radians a pixel covers (60 degrees over 1440 rows); set from the camera by blender_scene
DAY_SCALE = []       # Value nodes that turn "as bright as a white card in the sun" into scene light: 2^-EV
lin = F.lin


def new_material(name):
    mat = bpy.data.materials.new(name)
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    E.nt = nt
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat, nt, bsdf


def uv(name):
    """(u, v) of a UV map as export-blender.mjs wrote them (the importer stores v as 1 - v)."""
    node = E.nt.nodes.new("ShaderNodeUVMap")
    node.uv_map = name
    sep = E.nt.nodes.new("ShaderNodeSeparateXYZ")
    E.nt.links.new(node.outputs["UV"], sep.inputs[0])
    return E(sep.outputs["X"]), 1.0 - E(sep.outputs["Y"])


def raw_uv(name):
    """The UV map as Blender holds it (for image lookups: export-blender.mjs already flipped v for glTF)."""
    node = E.nt.nodes.new("ShaderNodeUVMap")
    node.uv_map = name
    return node.outputs["UV"]


def world_xz():
    """The game's (x, z) of the shading point: Blender (x, -y)."""
    geo, sep = E.nt.nodes.new("ShaderNodeNewGeometry"), E.nt.nodes.new("ShaderNodeSeparateXYZ")
    E.nt.links.new(geo.outputs["Position"], sep.inputs[0])
    return E(sep.outputs["X"]), -1.0 * E(sep.outputs["Y"])


def eye_distance():
    return E(E.nt.nodes.new("ShaderNodeCameraData").outputs["View Distance"])


def pixel():
    """What one pixel covers, in metres, at the shading point (stands in for GLSL's fwidth)."""
    return eye_distance() * PIXEL + 1e-4


COLOUR_LAYER = ""  # set per object (the importer names COLOR_0 "Color", but ask the mesh)


def colour_attr():
    node = E.nt.nodes.new("ShaderNodeVertexColor")
    node.layer_name = COLOUR_LAYER
    return node.outputs["Color"]


def layer_of(obj):
    global COLOUR_LAYER
    COLOUR_LAYER = obj.data.color_attributes[0].name if obj.data.color_attributes else ""


def clamp01(x):
    return mn(mx(x, 0.0), 1.0)


def box_cover(d, hw, px):
    """GLSL boxCover / lcover: how much of a px-wide footprint centred d from a line's middle (half-width hw) it covers."""
    return clamp01((mn(d + px * 0.5, hw) - mx(d - px * 0.5, -1.0 * hw)) / px)


def joints(x, s, w, px):
    f = absf(fract(x / s + 0.5) - 0.5) * s
    return box_cover(f, w, px) * clamp01(1.5 - px / (s * 0.25))


def day_scale():
    node = E.nt.nodes.new("ShaderNodeValue")
    node.label = "day scale (2^-EV, set after the exposure)"
    node.outputs[0].default_value = 1.0
    DAY_SCALE.append(node)
    return E(node.outputs[0])


def atlas_image():
    path = os.path.join(ROOT, (DATA.get("street") or {}).get("atlas", "street/atlas.png"))
    if not os.path.exists(path):
        LOG("street: no atlas at %s: pictures left out" % path)
        return None
    img = bpy.data.images.get("street atlas")
    if img is None:
        img = bpy.data.images.load(path)
        img.name = "street atlas"
    return img


def texture(img, vector, interpolation="Cubic"):
    tex = E.nt.nodes.new("ShaderNodeTexImage")
    tex.image, tex.interpolation = img, interpolation
    E.nt.links.new(vector, tex.inputs["Vector"])
    return tex.outputs["Color"]


def finish(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


# ------------------------------------------------------------------ street furniture (street_*)
# roughness, metal, coat by part
FINISH = {
    "lamps": (0.45, 0.6, 0.0), "signals": (0.4, 0.3, 0.0), "poles": (0.85, 0.0, 0.0), "signs": (0.35, 0.0, 0.3),
    "vending": (0.3, 0.0, 0.4), "bicycles": (0.4, 0.6, 0.0), "solids": (0.8, 0.0, 0.0),
}


def solid_material(obj, part):
    """streetMaterial (src/street-kit.js): COLOR_0, times the atlas picture where TEXCOORD_0 has one (-1 = none);
    light (TEXCOORD_1 r, g; TEXCOORD_2 b, day share) x picture: all of it at night, the day share by day."""
    layer_of(obj)
    mat, nt, bsdf = new_material(obj.name)
    night = ARGS.night
    if part == "wires":
        bsdf.inputs["Base Color"].default_value = (0.012, 0.012, 0.013, 1)
        bsdf.inputs["Roughness"].default_value = 0.5
        return finish(obj, mat)
    if part == "guard":  # white painted steel rails
        put(bsdf.inputs["Base Color"], colour_attr())
        bsdf.inputs["Roughness"].default_value = 0.35
        bsdf.inputs["Coat Weight"].default_value = 0.2
        return finish(obj, mat)
    rough, metal, coat = FINISH.get(part, (0.6, 0.0, 0.0))
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Coat Weight"].default_value = coat
    base = colour_attr()
    u, _ = uv("UVMap")
    has = u > -0.5
    picture = (1.0, 1.0, 1.0)
    img = atlas_image()
    if img is not None:
        pic = texture(img, raw_uv("UVMap"))
        picture = cmix(has, (1.0, 1.0, 1.0), pic)
        base = cmix(has, base, multiply(base, pic))
    put(bsdf.inputs["Base Color"], base)
    lr, lg = uv("UVMap.001")
    lb, share = uv("UVMap.002")
    comb = nt.nodes.new("ShaderNodeCombineColor")
    put(comb.inputs[0], lr)
    put(comb.inputs[1], lg)
    put(comb.inputs[2], lb)
    light = multiply(comb.outputs[0], picture) if img is not None else comb.outputs[0]
    put(bsdf.inputs["Emission Color"], light)
    # night: the light in full (x --street-glow); day: its day share, as bright after exposure as the game has it
    strength = share * day_scale() * (1.0 - night) + ARGS.street_glow * night
    put(bsdf.inputs["Emission Strength"], strength)
    mat.cycles.emission_sampling = "FRONT" if night > 0.3 and part in ("lamps", "signals", "vending", "signs") else "NONE"
    return finish(obj, mat)


def multiply(a, b):
    n = E.nt.nodes.new("ShaderNodeMix")
    n.data_type, n.blend_type = "RGBA", "MULTIPLY"
    n.inputs[0].default_value = 1.0
    put(n.inputs[6], a)
    put(n.inputs[7], b)
    return n.outputs[2]


# ------------------------------------------------------------------ pavements (PAVEMENT_GLSL)
def pavement_material(obj):
    """street_pavement: TEXCOORD_0 (d from the kerb line m, along m), _1 (stretch length, pavement width),
    _2 (flags: 1 junction at the start, 2 at the end). Gutter, kerb stones, 30 x 15 cm pavers in stretcher
    bond, dark bands across wide pavements, the yellow tactile line and the warning pads at junctions."""
    layer_of(obj)
    mat, nt, bsdf = new_material(obj.name)
    d, along = uv("UVMap")
    length, sw = uv("UVMap.001")
    flags, _ = uv("UVMap.002")
    wx, wz = world_xz()
    px = pixel()
    gutter = cscale(lin((0.6, 0.6, 0.58)), (0.95 - 0.08 * smooth(-0.3, 0.0, d)) * (1.0 - 0.35 * joints(along, 1.0, 0.006, px)))
    kerb = cscale(lin((0.74, 0.74, 0.71)), (1.0 - 0.35 * joints(along, 0.6, 0.005, px)) * (0.78 + 0.22 * smooth(0.0, 0.05, d)))
    row = floor(d / 0.15)
    x = along + F.mod(row, 2.0) * 0.15
    j = mx(joints(x, 0.3, 0.006, px), joints(d, 0.15, 0.006, px))
    tone = 0.92 + 0.12 * hash2(floor(x / 0.3) + floor(wx * 0.01) * 7.0, row + floor(wz * 0.01) * 13.0)
    shade = mix(1.0, tone, clamp01(1.5 - px * 8.0)) * (1.0 - 0.18 * j)
    shade = shade * (1.0 - 0.12 * box_cover(absf(fract(along / 3.0 + 0.5) - 0.5) * 3.0, 0.1, px) * (sw > 3.6))
    pavers = cscale(lin((0.7, 0.68, 0.64)), shade)
    at_start, at_end = F.mod(flags, 2.0), floor(flags / 2.0)
    end_dist = mn(mix(1e4, along, at_start), mix(1e4, length - along, at_end))
    line = box_cover(absf(d - 1.05), 0.15, px) * (end_dist > 1.2)
    half = mn(sw * 0.5, 1.6)
    pad = box_cover(end_dist - 0.6, 0.3, px) * box_cover(d - half, half - 0.25, px)
    tactile = mx(line, pad) * (sw > 1.8) * mix(0.4, 1.0, clamp01(1.3 - px * 14.0))
    bars = 0.5 + 0.5 * op("SINE", d * (6.2832 / 0.075))
    detail = clamp01(1.2 - px * 25.0)
    yellow = cscale(lin((0.86, 0.68, 0.1)), 1.0 - detail * 0.16 * (1.0 - bars))
    pavers = cmix(tactile, pavers, yellow)
    col = cmix(d < 0.0, cmix(d < 0.18, pavers, kerb), gutter)
    col = cscale(col, 0.94 + 0.1 * noise2(wx * 0.11, wz * 0.11))
    put(bsdf.inputs["Base Color"], col)
    put(bsdf.inputs["Roughness"], mix(0.82, 0.6, tactile))
    return finish(obj, mat)


# ------------------------------------------------------------------ open lots (LOT_GLSL)
def lot_material(obj):
    """street_lots: TEXCOORD_0 (u along the lot's long side, v across, m from its corner), _1 (L, W), _2 (kind, seed).
    kind: 0 car park, 1 school ground, 2 shrine / temple gravel, 3 building site, 4 waste ground, 5 track,
    7 a granite square (Tokyo Station's)."""
    layer_of(obj)
    mat, nt, bsdf = new_material(obj.name)
    u, v = uv("UVMap")
    L, W = uv("UVMap.001")
    kind, seed = uv("UVMap.002")
    wx, wz = world_xz()
    px = pixel()
    # 0 car park: asphalt, white bay lines (2.5 m bays, 5 m deep, rows facing 6 m aisles: 16 m repeat)
    park = cscale(lin((0.3, 0.305, 0.31)), 0.9 + 0.2 * noise2(wx * 0.3, wz * 0.3))
    vv = F.mod(v - 0.5, 16.0)
    in_bay = (vv < 5.0) + (vv > 11.0)
    sep = box_cover(absf(fract((u - 0.6) / 2.5 + 0.5) - 0.5) * 2.5, 0.06, px) * in_bay
    ends = box_cover(vv, 0.06, px) + box_cover(vv - 16.0, 0.06, px)
    fade = clamp01(1.5 - px * 6.0)
    park = cmix(clamp01(mx(sep, ends)) * fade * (u > 0.5) * (u < L - 0.4), park, lin((0.8, 0.8, 0.76)))
    # 1 school ground: packed sand, a white running track where there is room
    school = cscale(lin((0.7, 0.6, 0.47)), 0.88 + 0.2 * noise2(wx * 0.06, wz * 0.06, 4.0))
    cx, cy = u - L * 0.5, v - W * 0.5
    r = mn(W * 0.5 - 3.0, 22.0)
    hl = mn(L * 0.5 - 3.0 - r, 40.0)
    qx = mx(absf(cx) - hl, 0.0)
    dd = op("SQRT", qx * qx + cy * cy)
    lanes = box_cover(dd - r, 0.05, px)
    for i in (1, 2, 3):
        lanes = mx(lanes, box_cover(dd - (r - 1.2 * i), 0.05, px))
    room = (L > 50.0) * (W > 28.0)
    school = cmix(lanes * clamp01(1.5 - px * 5.0) * room, school, lin((0.86, 0.85, 0.8)))
    # 2 shrine / temple: raked gravel, a stone path up the middle of its long side
    gravel = cscale(lin((0.7, 0.68, 0.63)), 0.92 + 0.12 * noise2(wx * 3.0, wz * 3.0) * clamp01(1.0 - px * 20.0))
    path = box_cover(v - W * 0.5, 1.3, px)
    flagstones = 1.0 - 0.25 * box_cover(absf(fract(u / 0.9 + 0.5) - 0.5) * 0.9, 0.02, px) * clamp01(1.5 - px * 20.0)
    shrine = cmix(path, gravel, cscale(lin((0.6, 0.58, 0.55)), flagstones))
    # 3 building site, 4 waste ground
    site = cscale(lin((0.52, 0.45, 0.36)), 0.8 + 0.35 * noise2(wx * 0.15, wz * 0.15, 4.0))
    waste = cscale(lin((0.56, 0.53, 0.47)), 0.85 + 0.25 * noise2(wx * 0.1, wz * 0.1, 4.0))
    # 5 running track: terracotta, white lanes along it
    track = cscale(lin((0.66, 0.33, 0.24)), 0.94 + 0.1 * noise2(wx * 0.5, wz * 0.5))
    track = cmix(box_cover(absf(fract(v / 1.22 + 0.5) - 0.5) * 1.22, 0.025, px) * clamp01(1.5 - px * 10.0), track, lin((0.88, 0.88, 0.88)))
    # 7 granite square: 90 cm slabs each its own shade, fields framed by darker bands every 9 m
    qu, qv = u / 0.9, v / 0.9
    jt = mx(box_cover(absf(fract(qu + 0.5) - 0.5) * 0.9, 0.006, px), box_cover(absf(fract(qv + 0.5) - 0.5) * 0.9, 0.006, px))
    detail = clamp01(1.4 - px * 12.0)
    granite = cscale(lin((0.71, 0.7, 0.68)), 1.0 + detail * (0.07 * (hash2(floor(qu), floor(qv)) - 0.5) - 0.16 * jt))
    bands = mx(box_cover(absf(fract(u / 9.0 + 0.5) - 0.5) * 9.0, 0.3, px), box_cover(absf(fract(v / 9.0 + 0.5) - 0.5) * 9.0, 0.3, px))
    granite = cmix(bands * 0.8, granite, lin((0.6, 0.59, 0.57)))
    granite = cscale(granite, 0.96 + 0.06 * noise2(wx * 0.05, wz * 0.05))
    col = cmix(kind > 6.5, cmix(kind > 4.5, cmix(kind > 3.5, cmix(kind > 2.5, cmix(kind > 1.5, cmix(kind > 0.5, park, school), shrine), site), waste), track), granite)
    put(bsdf.inputs["Base Color"], col)
    put(bsdf.inputs["Roughness"], mix(0.9, 0.78, kind < 0.5))
    return finish(obj, mat)


# ------------------------------------------------------------------ road paint (paintMaterial)
def paint_material(obj):
    """street_paint: road words and arrows from the atlas. alpha = the picture's brightest channel; colour =
    picture / alpha x (0.82, 0.82, 0.78); worn in patches close up, an even dulled white from afar."""
    layer_of(obj)
    mat, nt, bsdf = new_material(obj.name)
    img = atlas_image()
    if img is None:
        out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
        nt.links.new(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], out.inputs["Surface"])
        return finish(obj, mat)
    pic = texture(img, raw_uv("UVMap"), "Linear")
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    E.nt.links.new(pic, sep.inputs[0])
    a = mx(mx(E(sep.outputs[0]), E(sep.outputs[1])), E(sep.outputs[2]))
    paint = multiply(pic, lin((0.82, 0.82, 0.78)))
    inv = 1.0 / mx(a, 0.01)
    put(bsdf.inputs["Base Color"], cscale(paint, inv))
    bsdf.inputs["Roughness"].default_value = 0.7
    wx, wz = world_xz()
    eye = eye_distance()
    wear = mix(0.84, 0.66 + 0.3 * noise2(wx * 1.7, wz * 2.3), clamp01(1.0 - eye / 70.0))
    alpha = a * wear * (a > 0.01)
    put(bsdf.inputs["Alpha"], alpha)
    return finish(obj, mat)


# ------------------------------------------------------------------ the road surface's own life (MARKS block)
def road_life(nt, base, across, along, length, lane_w, lanes, edge_at, kind):
    """Repaired patches a lane wide, iron utility covers, drain gratings by the kerb (src/shaders.js, the
    first #ifdef MARKS block of flatMaterial). Arguments are sockets (from blender_scene's road_material);
    returns the new base colour socket."""
    E.nt = nt
    across, along, length, lane_w, lanes, edge_at, kind = (E(x) for x in (across, along, length, lane_w, lanes, edge_at, kind))
    wx, wz = world_xz()
    on = (kind < 1.5) * (lanes > 0.5)
    lw = mx(lane_w, 2.0)
    seed = fract(length * 0.6180339)
    pa = pixel()
    cell_r = floor(along / 23.0)
    uu = across / lw
    h_r = hash2(cell_r + seed * 91.0, floor(uu + 8.0) + seed * 91.0)
    h_l = hash2(cell_r + 0.5 + seed * 37.0, seed * 37.0)
    r0 = cell_r * 23.0 + h_l * 9.0
    r1 = r0 + 3.0 + h_l * 7.0
    in_r = clamp01(mn(along - r0, r1 - along) / pa + 0.5) * clamp01((0.5 - absf(fract(uu) - 0.5)) * lw / pa)
    tone = 1.0 + (h_r > 0.62) * in_r * mix(-0.14, 0.1, h_r > 0.82) * (0.85 + 0.3 * noise2(wx * 1.3, wz * 1.3)) * on
    base = cscale(base, tone)
    # iron covers, one in most 31 m cells, somewhere across the carriageway
    cell_m = floor(along / 31.0)
    h_m = hash2(cell_m, seed * 53.0 + 3.0)
    mcx = (hash2(cell_m, seed + 7.0) * 2.0 - 1.0) * mx(edge_at - 1.2, 0.3)
    mcy = cell_m * 31.0 + 6.0 + h_m * 19.0
    dx, dy = across - mcx, along - mcy
    md = op("SQRT", dx * dx + dy * dy)
    cover = (h_m > 0.4) * clamp01((0.32 - md) / pa + 0.5) * on
    ring = clamp01((0.03 - absf(md - 0.29)) / pa + 0.5)
    detail = clamp01(1.0 - pa * 30.0)
    grid = (0.5 + 0.5 * op("SINE", dy * 70.0) * op("SINE", dx * 70.0)) * detail
    iron = cadd(cscale(lin((0.26, 0.25, 0.24)), 0.85 + 0.25 * grid), cscale((1.0, 1.0, 1.0), ring * detail * 0.03))
    base = cmix(cover, base, iron)
    # drain gratings at the kerb, every 15 m on one side or the other
    cell_d = floor(along / 15.0)
    side = mix(1.0, -1.0, hash2(cell_d, seed * 11.0) < 0.5)
    gx = absf(across - side * (edge_at + 0.35)) - 0.2
    gy = absf(along - cell_d * 15.0 - 7.5) - 0.45
    drain = clamp01(-1.0 * mx(gx, gy) / pa + 0.5) * (edge_at > 0.45) * on
    bars = 0.5 + 0.5 * op("SINE", along * (6.2832 / 0.06)) * detail
    return cmix(drain, base, cscale(lin((0.2, 0.2, 0.19)), 0.7 + 0.5 * bars))


# ------------------------------------------------------------------ paving patchwork (SURFACE == 1)
def paving_patchwork(nt, base, grid_angle):
    """From some way off (45-130 m) the open ground between buildings is not all one paving: plots of asphalt,
    gravel and packed earth in cells of 13 x 17 m along the street grid, low contrast. Returns the colour."""
    E.nt = nt
    wx, wz = world_xz()
    c, s = math.cos(grid_angle), math.sin(grid_angle)  # (grid_angle: the streets' direction in Blender's x, y)
    by = -1.0 * wz
    gx, gy = wx * c + by * s, by * c - wx * s
    cx, cy = floor(gx / 13.0), floor(gy / 17.0)
    h, h2 = hash2(cx + 41.7, cy + 41.7), hash2(cx + 9.3, cy + 9.3)
    plot = cmix(h < 0.5, (1.0, 1.0, 1.0), (0.96, 0.92, 0.85))
    plot = cmix(h < 0.42, plot, (1.02, 0.98, 0.92))
    plot = cmix(h < 0.3, plot, (0.8, 0.81, 0.83))
    plot = cscale(plot, 0.97 + 0.06 * h2)
    far = smooth(45.0, 130.0, eye_distance())
    return multiply(base, cmix(far, (1.0, 1.0, 1.0), plot))


# ------------------------------------------------------------------ trains (export/trains.glb)
def train_material(obj):
    """A car of src/trains.js: COLOR_0 body; TEXCOORD_0/1 light (r, g / b, day share); TEXCOORD_2 (lamp, stripe):
    lamp 5 a window (dark glass by day, lit tube light at night), stripe 1 takes the route's colour (point
    attribute "tint" on the instancer). Stainless body, painted stripe."""
    layer_of(obj)
    mat, nt, bsdf = new_material("train " + obj.name)
    night = ARGS.night
    lamp, stripe = uv("UVMap.002")
    window = absf(lamp - 5.0) < 0.5
    is_stripe = stripe > 0.5
    tint = nt.nodes.new("ShaderNodeAttribute")
    tint.attribute_type, tint.attribute_name = "INSTANCER", "tint"
    body = cmix(is_stripe, colour_attr(), tint.outputs["Color"])
    body = cmix(window, body, lin((0.07, 0.08, 0.09)))
    put(bsdf.inputs["Base Color"], body)
    put(bsdf.inputs["Metallic"], 0.75 * (1.0 - is_stripe) * (1.0 - window))
    put(bsdf.inputs["Roughness"], mix(mix(0.28, 0.4, is_stripe), 0.04, window))
    lr, lg = uv("UVMap")
    lb, share = uv("UVMap.001")
    comb = nt.nodes.new("ShaderNodeCombineColor")
    put(comb.inputs[0], lr)
    put(comb.inputs[1], lg)
    put(comb.inputs[2], lb)
    lamps = cscale(comb.outputs[0], share * day_scale() * (1.0 - night) + night)
    inside = cscale(lin((0.92, 0.96, 1.0)), window * 0.95 * ARGS.train_window_glow * night)
    put(bsdf.inputs["Emission Color"], cadd(lamps, inside))
    bsdf.inputs["Emission Strength"].default_value = 1.0
    mat.cycles.emission_sampling = "FRONT" if night > 0.3 else "NONE"
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


# ------------------------------------------------------------------ big screens (src/signs.js programme())
def screen_material(obj, clock_of, screen_glow, screen_day):
    """signs_screens with the programme data (export-blender.mjs: TEXCOORD_0 face u, v; _2 width, height;
    _3 seed): adverts from signs-s.png one after another, 4-8 s each by the screen's seed, fitted whole into
    the screen as the game fits them (a long band repeats the picture), a slow push-in, a dip through black at
    each cut, a glint once a picture, a black 25 cm bezel. clock_of(nt): the shot's time socket.
    Simplified from the game: one kind of transition (the dip), no LED grain, and the atlas-H posters the game
    mixes into wide screens are left out."""
    mat, nt, bsdf = new_material(obj.name)
    layer_of(obj)
    night = ARGS.night
    path = os.path.join(ROOT, (DATA.get("signs") or {}).get("atlases", {}).get("screens", "signs/signs-s.png"))
    bsdf.inputs["Base Color"].default_value = (0.01, 0.01, 0.012, 1)
    bsdf.inputs["Roughness"].default_value = 0.3
    if not os.path.exists(path):
        LOG("screens: no %s: plain grey screens" % path)
        bsdf.inputs["Emission Color"].default_value = (0.3, 0.3, 0.3, 1)
        ad = None
    else:
        img = bpy.data.images.get("screen atlas") or bpy.data.images.load(path)
        img.name = "screen atlas"
        pu, pv = uv("UVMap")
        pv = 1.0 - pv  # (TEXCOORD_0 here is a picture coordinate, written with glTF's flip: v up the face is 1 - it)
        w, h = uv("UVMap.002")
        seed, _ = uv("UVMap.003")
        shape = w / mx(h, 0.1)
        bx, by = 0.25 / mx(w, 0.5), 0.25 / mx(h, 0.5)
        on = (pu > bx) * (pu < 1.0 - bx) * (pv > by) * (pv < 1.0 - by)
        qx, qy = (pu - bx) / (1.0 - 2.0 * bx), (pv - by) / (1.0 - 2.0 * by)
        t_now = E(clock_of(nt))
        dur = 4.0 + 4.0 * fract(seed * 7.13)
        t = t_now / dur + seed * 17.0
        cut = floor(t)
        age = fract(t) * dur
        n = cut * 7.0 + floor(seed * 97.0)
        z = 1.0 + 0.05 * age / dur
        qx, qy = (qx - 0.5) / z + 0.5, (qy - 0.5) / z + 0.5
        portrait = shape < 0.85
        ip, il = F.mod(n, 6.0), F.mod(n, 20.0)
        rx = mix(F.mod(il, 4.0) * 512.0, ip * 256.0, portrait)
        ry = mix(floor(il / 4.0) * 288.0, 1440.0, portrait)
        rw = mix(512.0, 256.0, portrait)
        rh = mix(288.0, 456.0, portrait)
        a = mix(512.0 / 288.0, 256.0 / 456.0, portrait)
        long_band = shape > a * 1.45
        wide = (shape > a) * (1.0 - long_band)
        k = mx(floor(shape / a + 0.5), 1.0)
        qx = mix(mix(qx, (qx - 0.5) * shape / a + 0.5, wide), fract(qx * k), long_band)
        qy = mix(qy, (qy - 0.5) * a / shape + 0.5, shape < a)
        qx, qy = mn(mx(qx, 0.002), 0.998), mn(mx(qy, 0.002), 0.998)
        at = nt.nodes.new("ShaderNodeCombineXYZ")
        put(at.inputs[0], (rx + 1.0 + qx * (rw - 2.0)) / 2048.0)
        put(at.inputs[1], (2048.0 - (ry + rh - 1.0) + qy * (rh - 2.0)) / 2048.0)
        ad = texture(img, at.outputs[0], "Linear")
        ad = cscale(ad, smooth(0.0, 0.55, age))  # the dip through black at each cut
        g = qx + qy * 0.5 - (age - 1.0) * 1.4
        ad = cadd(ad, cscale((1.0, 1.0, 1.0), op("EXPONENT", g * g * -60.0) * 0.18))
        ad = cscale(ad, on)
        put(bsdf.inputs["Emission Color"], ad)
    put(bsdf.inputs["Emission Strength"], screen_glow * night + screen_day * day_scale() * (1.0 - night))
    mat.cycles.emission_sampling = "FRONT"
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


# ------------------------------------------------------------------ Ginza's lit flagship facades (signs_facades)
def facades_material(obj):
    """signs_facades (src/signs.js facade()): TEXCOORD_0 = the face's (u, v) 0..1; TEXCOORD_1 = (house + seed,
    round(w x 10) x 10000 + round(h x 10)). One of five skins per house (vertical fins, a dot screen, a lattice,
    banded glass with mullions, frosted columns), lit warm from behind at night, brightest low and in the
    middle; by day pale glass. The house's name plate (signs-s.png y 1896 + 76 x floor(house / 4)) near the top.
    Simplified: the strip over the door is left out."""
    mat, nt, bsdf = new_material(obj.name)
    layer_of(obj)
    night = ARGS.night
    u, v = uv("UVMap")
    v = 1.0 - v  # (picture coordinate, flipped for glTF by export-blender.mjs: v up the face)
    hs, wh = uv("UVMap.001")
    brand = floor(hs)
    seed = fract(hs)
    w = floor(wh / 10000.0) / 10.0
    h = F.mod(wh, 10000.0) / 10.0
    mx_, my_ = u * w, v * h
    px = pixel()
    pat = F.mod(brand * 2.0 + floor(fract(seed * 3.1) * 2.0), 5.0)
    ct = fract(seed * 3.77 + brand * 0.21)
    # (the game's tints are display values: linearised, or every facade glows the same near-white)
    tint = cmix(ct < 0.92, lin((0.74, 0.96, 0.92)), lin((1.0, 0.74, 0.64)))
    tint = cmix(ct < 0.84, tint, lin((0.86, 0.93, 1.0)))
    tint = cmix(ct < 0.6, tint, lin((1.0, 0.9, 0.72)))
    tint = cmix(ct < 0.34, tint, lin((1.0, 0.8, 0.58)))
    # the five skins
    f0 = absf(fract(mx_ / 0.9) - 0.5) * 2.0
    p0 = 0.4 + 0.9 * smooth(0.72, 0.95, f0)
    qx, qy = fract(mx_ / 0.36) - 0.5, fract(my_ / 0.36) - 0.5
    r = 0.12 + 0.26 * noise2(mx_ * 0.09 + seed * 9.0, my_ * 0.05 + seed * 9.0)
    p1 = 0.15 + 1.0 * (1.0 - smooth(r - 0.05, r + 0.03, op("SQRT", qx * qx + qy * qy)))
    ax, ay = mx_ / 1.2, my_ * 0.62 / 1.2
    p2 = 0.3 + 0.85 * mx(smooth(0.36, 0.47, absf(fract(ax + ay) - 0.5)), smooth(0.36, 0.47, absf(fract(ax - ay) - 0.5)))
    bnd = fract(my_ / 1.5)
    mull = smooth(0.0, 0.06, absf(fract(mx_ / 2.4) - 0.5) * 2.4 - 0.04)
    p3 = mix(0.35, 1.05, smooth(0.05, 0.35, bnd) * (1.0 - smooth(0.7, 0.98, bnd))) * mix(0.25, 1.0, mull)
    col_i = floor(mx_ / 2.2)
    f4 = absf(fract(mx_ / 2.2) - 0.5) * 2.0
    p4 = (0.55 + 0.6 * hash2(col_i, seed * 17.0)) * (1.0 - 0.55 * smooth(0.82, 0.98, f4)) * (0.85 + 0.3 * smooth(0.0, 1.0, fract(my_ / 9.0 + hash2(col_i, 3.0))))
    p = mix(mix(mix(mix(p4, p3, pat < 3.5), p2, pat < 2.5), p1, pat < 1.5), p0, pat < 0.5)
    avg = mix(mix(mix(mix(0.72, 0.6, pat < 3.5), 0.58, pat < 2.5), 0.48, pat < 1.5), 0.55, pat < 0.5)
    p = mix(avg, p, clamp01(1.6 - px * 5.0))
    # the building behind the skin: floor slabs every 4 m and mullions every 1.8 m show as dark lines, so a
    # facade reads as a lit shop front rather than a blank light panel
    floor_line = 1.0 - smooth(0.0, 0.06, absf(fract(my_ / 4.0) - 0.5) - 0.44)
    mullion = 1.0 - smooth(0.0, 0.04, absf(fract(mx_ / 1.8) - 0.5) - 0.46)
    p = p * (1.0 - 0.65 * mx(floor_line, mullion) * clamp01(1.4 - px * 6.0))
    vv = my_ / mx(h, 1.0)
    core = op("EXPONENT", -1.0 * ((u - 0.5) * 2.0) * ((u - 0.5) * 2.0) - ((vv - 0.22) * 2.4) * ((vv - 0.22) * 2.4))
    grad = mix(1.0, 0.3, smooth(0.0, 1.0, vv))
    edge = smooth(0.0, 0.7, mx_) * smooth(0.0, 0.7, w - mx_) * smooth(0.0, 0.5, h - my_)
    glow = cscale(tint, p * (0.5 * grad + 0.75 * core) * mix(0.35, 1.0, edge))
    day = cmix(p * 0.75, lin((0.56, 0.56, 0.54)), lin((0.8, 0.79, 0.76)))
    # the name plate near the top, centred
    plate = None
    path = os.path.join(ROOT, (DATA.get("signs") or {}).get("atlases", {}).get("screens", "signs/signs-s.png"))
    if os.path.exists(path):
        img = bpy.data.images.get("screen atlas") or bpy.data.images.load(path)
        img.name = "screen atlas"
        pw = mn(mx(w * 0.42, 3.5), 9.0)
        ph = pw * (76.0 / 384.0)
        sx = (mx_ - (w - pw) * 0.5) / pw
        sy = (my_ - (h - ph - 1.4)) / ph
        inside = (sx > 0.0) * (sx < 1.0) * (sy > 0.0) * (sy < 1.0)
        at = nt.nodes.new("ShaderNodeCombineXYZ")
        put(at.inputs[0], (F.mod(brand, 4.0) * 384.0 + 1.0 + clamp01(sx) * 382.0) / 2048.0)
        put(at.inputs[1], (2048.0 - (1896.0 + floor(brand / 4.0) * 76.0 + 75.0) + clamp01(sy) * 74.0) / 2048.0)
        logo = texture(img, at.outputs[0], "Linear")
        day = cmix(inside, day, logo)
        glow = cmix(inside, glow, cscale(logo, 1.05))
    put(bsdf.inputs["Base Color"], day)
    bsdf.inputs["Roughness"].default_value = 0.2
    put(bsdf.inputs["Emission Color"], glow)
    put(bsdf.inputs["Emission Strength"], ARGS.sign_glow * FACADE_GLOW * night)
    mat.cycles.emission_sampling = "FRONT" if night > 0 else "NONE"
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


FACADE_GLOW = 0.9  # (the game's facade glow per sign is not exported; this stands in for it)
