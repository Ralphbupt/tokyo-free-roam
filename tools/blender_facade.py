# The game's building façades (src/shaders.js, buildingMaterial) rebuilt as Cycles materials.
#
# The game draws every wall with one shader that branches on the building's style. A path tracer is
# better served by one small material per kind of wall: apply() sorts the faces of the exported mesh
# into roof, and (style, plant floor, Times Square screens) combinations, and builds a material for
# each combination that is actually there.
#
# What the mesh carries (tools/export-blender.mjs): UVMap (bays along the wall, height m),
# UVMap.001 (tier base, tier top), UVMap.002 (seed, roof), UVMap.003 (glass, style code),
# UVMap.004 (building top, bay width m); the importer stores v as 1 - v.

import bpy
import numpy as np

lin = lambda c: tuple(max(v, 0.0) ** 2.2 for v in c)  # the game's colours are display values

FOLD = {
    "ADD": lambda a, b: a + b, "SUBTRACT": lambda a, b: a - b, "MULTIPLY": lambda a, b: a * b, "DIVIDE": lambda a, b: a / b,
    "LESS_THAN": lambda a, b: float(a < b), "GREATER_THAN": lambda a, b: float(a > b),
    "MINIMUM": min, "MAXIMUM": max, "FLOOR": lambda a: float(np.floor(a)), "FRACT": lambda a: a - float(np.floor(a)),
    "ROUND": lambda a: float(np.round(a)), "ABSOLUTE": abs, "SINE": lambda a: float(np.sin(a)), "COSINE": lambda a: float(np.cos(a)), "EXPONENT": lambda a: float(np.exp(a)), "FLOORED_MODULO": lambda a, b: a - b * float(np.floor(a / b)), "SQRT": lambda a: a ** 0.5,
}


class E:
    """A number in the node tree being built: a socket, or a plain float. Arithmetic on it adds Math nodes."""
    nt = None

    def __init__(self, v):
        self.v = v.v if isinstance(v, E) else v

    __add__ = lambda a, b: op("ADD", a, b)
    __radd__ = lambda a, b: op("ADD", b, a)
    __sub__ = lambda a, b: op("SUBTRACT", a, b)
    __rsub__ = lambda a, b: op("SUBTRACT", b, a)
    __mul__ = lambda a, b: op("MULTIPLY", a, b)
    __rmul__ = lambda a, b: op("MULTIPLY", b, a)
    __truediv__ = lambda a, b: op("DIVIDE", a, b)
    __rtruediv__ = lambda a, b: op("DIVIDE", b, a)
    __lt__ = lambda a, b: op("LESS_THAN", a, b)
    __gt__ = lambda a, b: op("GREATER_THAN", a, b)


def raw(x):
    return x.v if isinstance(x, E) else x


def put(sock, v):
    v = raw(v)
    if isinstance(v, (int, float)):
        sock.default_value = v
    elif isinstance(v, (tuple, list)):
        sock.default_value = (*v, 1.0)[: len(sock.default_value)]
    else:
        E.nt.links.new(v, sock)


def op(name, *args):
    vals = [raw(a) for a in args]
    if all(isinstance(v, (int, float)) for v in vals):
        return E(FOLD[name](*vals))
    # the usual no-ops, so that Python-side constants cost no nodes
    if name == "MULTIPLY" and any(isinstance(v, (int, float)) and v == 1 for v in vals):
        return E(vals[0] if isinstance(vals[1], (int, float)) else vals[1])
    if name == "MULTIPLY" and any(isinstance(v, (int, float)) and v == 0 for v in vals):
        return E(0.0)
    if name == "ADD" and any(isinstance(v, (int, float)) and v == 0 for v in vals):
        return E(vals[0] if isinstance(vals[1], (int, float)) else vals[1])
    n = E.nt.nodes.new("ShaderNodeMath")
    n.operation = name
    for i, v in enumerate(vals):
        put(n.inputs[i], v)
    return E(n.outputs[0])


fract = lambda a: op("FRACT", a)
floor = lambda a: op("FLOOR", a)
absf = lambda a: op("ABSOLUTE", a)
mn = lambda a, b: op("MINIMUM", a, b)
mx = lambda a, b: op("MAXIMUM", a, b)
mod = lambda a, b: op("FLOORED_MODULO", a, b)
band = lambda x, lo, hi: (x > lo) * (x < hi)
mix = lambda a, b, t: a + (b - a) * t  # a where t is 0, b where it is 1
near = lambda x, at, w: absf(x - at) < w


def smooth(lo, hi, x):
    """GLSL's smoothstep."""
    n = E.nt.nodes.new("ShaderNodeMapRange")
    n.interpolation_type = "SMOOTHSTEP"
    put(n.inputs["Value"], x)
    put(n.inputs["From Min"], lo)
    put(n.inputs["From Max"], hi)
    return E(n.outputs["Result"])


# ---- the night light show (src/lightshow.js; showAt() in src/shaders.js)
SHOW_GLOW = 2.0
SHOW_PALETTE = 1  # 1: one palette for the whole city (uShowPalette in src/shaders.js); 0: every tower its own colour


def show_field(waves, clock_of):
    """Where this point stands in the show: (the shock front passing 0..1, behind a front 0..1, the clock).
    waves: [x, z, the second of the shot it started at] for each wave."""
    geo, sep = E.nt.nodes.new("ShaderNodeNewGeometry"), E.nt.nodes.new("ShaderNodeSeparateXYZ")
    E.nt.links.new(geo.outputs["Position"], sep.inputs[0])
    gx, gz = E(sep.outputs["X"]), -1.0 * E(sep.outputs["Y"])
    t = E(clock_of(E.nt))
    front = on = None
    for x, z, t0 in waves:
        age = t - t0
        live = (age > 0.0) * (age < 42.0)
        dx, dz = gx - x, gz - z
        d = op("SQRT", dx * dx + dz * dz)
        f = (1.0 - smooth(0.0, 34.0, absf(d - age * 230.0))) * op("EXPONENT", age * -0.1) * live
        o = (d < age * 230.0) * (1.0 - smooth(28.0, 42.0, age)) * live
        front, on = (f, o) if front is None else (mx(front, f), mx(on, o))
    return front, on, t


# The browser's show (src/shaders.js showLook, 2026-11-27): four two-colour looks (gold, vermilion red, amber, champagne; the user's choice "A gold-red", lasers red and gold),
# nine seconds each, carried across the skyline in bands 420 m apart that travel, turned a little with each
# look; only the windows lit; one tower in four runs its light up the floors. SHOW_STYLE "palette" = the old one.
SHOW_STYLE = "looks"
SHOW_LOOKS = [((1.0, 0.78, 0.3), (1.0, 0.92, 0.7)), ((1.0, 0.42, 0.24), (1.0, 0.86, 0.68)),
              ((1.0, 0.62, 0.22), (1.0, 0.88, 0.7)), ((1.0, 0.9, 0.72), (1.0, 0.97, 0.9))]
# share of towers that join the show, and how much brighter those that do shine (see looks_show);
# blender_scene.py sets them from --show-join / --show-join-boost
SHOW_JOIN, SHOW_JOIN_BOOST = 0.45, 1.6


def look_colour(k, which):
    """Colour `which` (0 the look's own, 1 the pale one) of look k (a socket, 0..3)."""
    ramp = E.nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    els = ramp.color_ramp.elements
    for i, pair in enumerate(SHOW_LOOKS):
        el = els[i] if i < 2 else els.new(i / 4.0)
        el.position, el.color = i / 4.0, (*lin(pair[which]), 1.0)
    put(ramp.inputs["Fac"], (k + 0.5) / 4.0)
    return ramp.outputs["Color"]


def looks_show(waves, clock_of):
    def show(seed, screen, y, fl, idx, top):
        front, on, t = show_field(waves, clock_of)
        geo, sep = E.nt.nodes.new("ShaderNodeNewGeometry"), E.nt.nodes.new("ShaderNodeSeparateXYZ")
        E.nt.links.new(geo.outputs["Position"], sep.inputs[0])
        gx, gz = E(sep.outputs["X"]), -1.0 * E(sep.outputs["Y"])
        look = t / 9.0
        li = floor(look)
        lf = smooth(0.78, 1.0, fract(look))
        k0 = mod(li, 4.0)
        k1 = mod(li + 1.0, 4.0)
        ca = cmix(lf, look_colour(k0, 0), look_colour(k1, 0))
        cb = cmix(lf, look_colour(k0, 1), look_colour(k1, 1))
        turn = li * 2.4
        ph = (gx * op("COSINE", turn) + gz * op("SINE", turn)) / 420.0 - t * 0.32 + fract(seed * 5.3) * 0.15
        wave = 0.5 + 0.5 * op("SINE", ph * 6.2832)
        rgb = cmix(smooth(0.35, 0.75, wave), cb, ca)
        bright = 0.12 + 0.88 * smooth(0.5, 0.95, wave)
        runs = fract(seed * 3.7) < 0.25
        bright = bright * mix(1.0, 0.35 + 0.65 * smooth(0.2, 0.8, fract(fl / 12.0 - t * 0.5 + seed)), runs)
        # (2026-11-28 polish) the film's finale read as a city of evenly glowing orange blocks. Only some
        # towers join (SHOW_JOIN), each at its own level, and in those only some windows (a share per
        # tower), so a wall reads as lit windows and the skyline as many dark towers among bright ones.
        # SHOW_JOIN 1 = the old show.
        if SHOW_JOIN < 1.0:
            joins = fract(seed * 11.3) < SHOW_JOIN
            level = 0.35 + 0.65 * fract(seed * 19.1)
            pane = hash2(idx * 1.37 + seed * 17.0, floor(fl) * 1.91 + seed * 5.0) < 0.4 + 0.45 * fract(seed * 7.7)
            bright = bright * joins * level * pane * SHOW_JOIN_BOOST
        glow = cadd(cscale(cadd(cscale(rgb, bright * on * 0.95), cscale((0.8, 0.95, 1.0), front * 1.3)), screen), cscale(rgb, front * 0.12))
        return cscale(glow, SHOW_GLOW)
    return show


def facade_show(waves, clock_of):
    """Behind the shock front every window joins in, each building with its own colour and rhythm."""
    if SHOW_STYLE == "looks":
        return looks_show(waves, clock_of)

    def show(seed, screen, y, fl, idx, top):
        front, on, t = show_field(waves, clock_of)
        if SHOW_PALETTE:  # cyan through blue and violet to pink, drifting to and fro; one tower in eight in gold
            drift = fract(seed * 7.31 + t * 0.05)
            rgb = linearised(hue(mix(0.53 + 0.4 * absf(2.0 * drift - 1.0), 0.11, fract(seed * 5.3) < 0.12), 0.85))
        else:
            rgb = linearised(hue(fract(seed * 7.31 + t * 0.07), 0.85))
        kind = fract(seed * 3.7)
        pulse = 0.55 + 0.45 * op("SINE", t * 4.0 + seed * 40.0)                      # the whole tower pulsing
        climb = smooth(0.3, 0.7, fract(fl / 14.0 - t * 0.6 + seed))                 # bands climbing
        bars = (y / mx(top, 3.4)) < 0.2 + 0.8 * absf(op("SINE", t * (1.2 + 2.0 * hash2(idx, seed * 9.0)) + idx))  # equaliser bars
        beat = mix(mix(bars, climb, kind < 0.67), pulse, kind < 0.34)
        glow = cadd(cscale(rgb, beat * on * screen * 1.15 + front * 0.22), cscale((0.6, 0.9, 1.0), front * screen * 1.85))
        return cscale(glow, SHOW_GLOW)
    return show


def ground_show(mat, waves, clock_of, colour=(0.1, 0.45, 1.0), strength=0.55):
    """The shock front crossing roofs, streets and pavements: a ring of light."""
    E.nt = mat.node_tree
    bsdf = next(n for n in E.nt.nodes if n.type == "BSDF_PRINCIPLED")
    front, _, _ = show_field(waves, clock_of)
    put(bsdf.inputs["Emission Color"], cscale(colour, front * (strength * SHOW_GLOW)))
    bsdf.inputs["Emission Strength"].default_value = 1.0


def hash2(x, y):
    comb = E.nt.nodes.new("ShaderNodeCombineXYZ")
    put(comb.inputs[0], x)
    put(comb.inputs[1], y)
    n = E.nt.nodes.new("ShaderNodeTexWhiteNoise")
    n.noise_dimensions = "2D"
    E.nt.links.new(comb.outputs[0], n.inputs["Vector"])
    return E(n.outputs["Value"])


def noise2(x, y, detail=2.0):
    comb = E.nt.nodes.new("ShaderNodeCombineXYZ")
    put(comb.inputs[0], x)
    put(comb.inputs[1], y)
    n = E.nt.nodes.new("ShaderNodeTexNoise")
    n.noise_dimensions = "2D"
    n.inputs["Scale"].default_value = 1.0
    n.inputs["Detail"].default_value = detail
    E.nt.links.new(comb.outputs[0], n.inputs["Vector"])
    return E(n.outputs["Fac"])


# ---- colours: a socket or an (r, g, b) tuple
def cmix(t, a, b):
    """a where t is 0, b where it is 1."""
    t = raw(t)
    if isinstance(t, (int, float)) and t in (0, 1):
        return b if t else a
    n = E.nt.nodes.new("ShaderNodeMix")
    n.data_type = "RGBA"
    put(n.inputs[0], t)
    put(n.inputs[6], a)
    put(n.inputs[7], b)
    return n.outputs[2]


def cscale(c, k):
    k = raw(k)
    if isinstance(c, tuple) and isinstance(k, (int, float)):
        return tuple(v * k for v in c)
    n = E.nt.nodes.new("ShaderNodeVectorMath")
    n.operation = "SCALE"
    put(n.inputs[0], c)
    put(n.inputs["Scale"], k)
    return n.outputs[0]


def cadd(a, b):
    n = E.nt.nodes.new("ShaderNodeVectorMath")
    n.operation = "ADD"
    put(n.inputs[0], a)
    put(n.inputs[1], b)
    return n.outputs[0]


def hue(h, s=1.0, v=1.0):
    n = E.nt.nodes.new("ShaderNodeCombineColor")
    n.mode = "HSV"
    put(n.inputs[0], h)
    put(n.inputs[1], s)
    put(n.inputs[2], v)
    return n.outputs[0]


def linearised(c):
    n = E.nt.nodes.new("ShaderNodeGamma")
    put(n.inputs["Color"], c)
    n.inputs["Gamma"].default_value = 2.2
    return n.outputs[0]


def uv(index):
    node = E.nt.nodes.new("ShaderNodeUVMap")
    node.uv_map = "UVMap" if index == 0 else "UVMap.%03d" % index
    sep = E.nt.nodes.new("ShaderNodeSeparateXYZ")
    E.nt.links.new(node.outputs["UV"], sep.inputs[0])
    return E(sep.outputs["X"]), 1.0 - E(sep.outputs["Y"])


# Wall and roof colours come from the game, where pale tile and render are 0.7-0.86 (linear) and a quarter
# to a half of all walls lie above 0.55. Under a physical sun that reads as burnt white. Above WALL_KNEE the
# brightness is rolled off smoothly towards WALL_MAX (hue kept, order of light and dark walls kept).
# blender_scene.py sets these from --wall-albedo-max / --wall-albedo-knee; WALL_MAX <= 0 turns it off.
WALL_MAX, WALL_KNEE = 0.6, 0.4


def soft_albedo(col):
    if WALL_MAX <= 0 or WALL_KNEE >= WALL_MAX:
        return col
    dot = E.nt.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    put(dot.inputs[0], col)
    dot.inputs[1].default_value = (0.2126, 0.7152, 0.0722)
    lum = E(dot.outputs["Value"])
    span = WALL_MAX - WALL_KNEE
    rolled = mn(lum, WALL_KNEE) + span * (1.0 - op("EXPONENT", mx(lum - WALL_KNEE, 0.0) * (-1.0 / span)))
    return cscale(col, rolled / mx(lum, 1e-4))


# Landmarks dressed by where they stand (scene.json landmarkBoxes, set by blender_scene.py):
# id -> (wall colour, roof colour), display values. Tokyo Station: red brick with dark slate roofs and domes.
DRESS = {}  # (Tokyo Station is its own mesh now, src/station.js: blender_scene.station_material)
BOXES = []  # [{id, x, z, L, W, a, h}] in game axes


def start(name, colour_layer, wall=None):
    mat = bpy.data.materials.new(name)
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    E.nt = nt
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    if wall is not None:
        rgb = nt.nodes.new("ShaderNodeRGB")
        rgb.outputs[0].default_value = (*lin(wall), 1.0)
        return mat, bsdf, rgb.outputs[0]
    vc = nt.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = colour_layer
    return mat, bsdf, soft_albedo(wall_tint(vc.outputs["Color"]))


# The game's wall colours are mostly pale render, which under a physical sun reads as one field of grey-white
# boxes. Most buildings (WALL_TINT_SHARE) are pulled towards one of the colours Tokyo's walls actually come in
# (tile, concrete, painted render; display values), chosen per building by its seed, and every building gets
# its own brightness (+-WALL_TINT_JITTER). Roofs share their building's choice. WALL_TINT_SHARE 0 = the old look.
WALL_TINT_SHARE, WALL_TINT_AMOUNT, WALL_TINT_JITTER = 0.65, 0.7, 0.16
WALL_PALETTE = [
    (0.80, 0.77, 0.70),  # off-white render
    (0.76, 0.68, 0.56),  # beige tile
    (0.62, 0.58, 0.52),  # warm grey tile
    (0.57, 0.57, 0.56),  # grey concrete
    (0.40, 0.40, 0.41),  # dark grey panel
    (0.56, 0.42, 0.32),  # brown tile
    (0.66, 0.68, 0.70),  # pale blue-grey panel
    (0.70, 0.64, 0.60),  # pinkish beige render
]


def wall_tint(col):
    if WALL_TINT_SHARE <= 0:
        return col
    seed, _ = uv(2)
    ramp = E.nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    els = ramp.color_ramp.elements
    n = len(WALL_PALETTE)
    for i, c in enumerate(WALL_PALETTE):
        el = els[i] if i < 2 else els.new(i / n)
        el.position, el.color = i / n, (*lin(c), 1.0)
    put(ramp.inputs["Fac"], hash2(seed * 53.1, 2.7))
    pulled = (hash2(seed * 29.3, 8.1) < WALL_TINT_SHARE) * WALL_TINT_AMOUNT
    out = cmix(pulled, col, ramp.outputs["Color"])
    return cscale(out, 1.0 + WALL_TINT_JITTER * 2.0 * (hash2(seed * 71.7, 5.3) - 0.5))


WINDOW_GLOW = 1.7  # (belongs with NIGHT_EXPOSURE in blender_scene.py)
# by day (blender_scene.py: --glass-tilt, --glass-variation): how far a pane's normal may lean (the warp is
# smooth over several bays and floors), and how much the reflectance drifts across a wall (0.25 = +-25 %)
GLASS_TILT, GLASS_VARIATION = 0.012, 0.25
OPENINGS = [((0.27, 0.2), (0.73, 0.8)), ((0.3, 0.22), (0.7, 0.78)), ((0.24, 0.3), (0.76, 1.02)),
            ((0.035, 0.03), (0.965, 0.985)), ((0.03, 0.36), (0.97, 0.86)), ((0.1, 0.22), (0.9, 0.96))]
FLOOR_HEIGHT = [3.3, 3.0, 3.5, 4.0, 3.6, 3.8]
# shop signs: (share of shops up to, colour)
BRANDS = [(0.0, (0.09, 0.1, 0.11)), (0.2, (0.1, 0.24, 0.16)), (0.36, (0.4, 0.09, 0.1)), (0.5, (0.1, 0.15, 0.32)),
          (0.62, (0.78, 0.76, 0.7)), (0.76, (0.55, 0.36, 0.12)), (0.88, (0.42, 0.2, 0.38))]


GRID_ANGLE = 0.0  # which way the street grid runs (radians); blender_scene.py sets it from the roads
ADS = None  # the sheet of adverts for Times Square's screens (tools/make_ads.py): a path, set by blender_scene.py
ADS_GRID = (8, 4)  # its columns and rows
ADS_MIRROR = False  # True if the wall's own coordinate runs right to left as seen from the street


def roof_material(colour_layer, colour=None):
    """Felt and gravel in patches, and what stands on a roof: air handlers, hatches, tank housings,
    drawn flat with a line of shadow beside them, which is all a camera above the skyline can tell."""
    mat, bsdf, wall = start("roof" if colour is None else "roof dressed", colour_layer, colour)
    seed, _ = uv(2)
    geo = E.nt.nodes.new("ShaderNodeNewGeometry")
    turn = E.nt.nodes.new("ShaderNodeMapping")
    turn.inputs["Rotation"].default_value = (0.0, 0.0, -GRID_ANGLE)
    E.nt.links.new(geo.outputs["Position"], turn.inputs["Vector"])
    sep = E.nt.nodes.new("ShaderNodeSeparateXYZ")
    E.nt.links.new(turn.outputs[0], sep.inputs[0])
    rx, ry = E(sep.outputs["X"]), E(sep.outputs["Y"])
    stain = noise2(rx * 0.11 + seed * 20.0, ry * 0.11)
    patch = noise2(rx * 0.035 + seed * 7.0, ry * 0.035, 1.0) > 0.56
    tone = 0.62 + 0.45 * hash2(seed * 61.0, 4.0)
    # (2026-11-28) the stain spread over its full range (noise sits in about 0.3-0.7): close roofs read as
    # weathered, not as one flat colour
    col = cscale(wall, tone * (0.74 + 0.4 * smooth(0.3, 0.7, stain)) * (1.0 - 0.22 * patch))
    # close up only: the joints of the concrete slabs or sheet (3 m), a little darker, and the odd dark
    # streak of a drain run; faded out by 90 m, where they would only shimmer
    near_k = mn(mx(1.0 - E(E.nt.nodes.new("ShaderNodeCameraData").outputs["View Distance"]) / 90.0, 0.0), 1.0)
    jx, jy = fract(rx / 3.0 + seed * 3.0), fract(ry / 3.0 + seed * 7.0)
    joint = mx(mn(jx, 1.0 - jx) < 0.012, mn(jy, 1.0 - jy) < 0.012)
    drain = smooth(0.62, 0.7, noise2(rx * 0.06 + seed * 41.0, ry * 0.6, 1.0))
    col = cscale(col, 1.0 - near_k * (0.22 * joint + 0.18 * drain))
    # Tokyo roofs are not all the wall's colour: some are dark asphalt sheet, some the grey-green of
    # waterproofing paint (chosen per building), so an aerial view is not a field of pale clay
    kind = hash2(seed * 37.0, 9.0)
    col = cmix((kind < 0.22) * 0.85, col, cscale(lin((0.2, 0.2, 0.21)), 0.85 + 0.3 * stain))
    col = cmix((kind > 0.8) * 0.8, col, cscale(lin((0.42, 0.5, 0.45)), 0.85 + 0.3 * stain))
    cell = 6.5
    cx, cy = rx / cell + seed * 13.0, ry / cell + seed * 5.0
    ix, iy, fx, fy = floor(cx), floor(cy), fract(cx), fract(cy)
    h = hash2(ix, iy + seed * 31.0)
    w, d = 0.25 + 0.4 * fract(h * 7.0), 0.22 + 0.4 * fract(h * 13.0)
    there = h > 0.66
    box = there * band(fx, 0.18, 0.18 + w) * band(fy, 0.2, 0.2 + d)
    shadow = there * band(fx, 0.18 + w, 0.26 + w) * band(fy, 0.14, 0.2 + d)
    pale = fract(h * 29.0) > 0.45
    ribs = 0.85 + 0.3 * (fract(fx * 14.0) > 0.5)
    col = cscale(col, 1.0 - 0.5 * shadow * (1.0 - box))
    col = cmix(box, col, cscale(cmix(pale, (0.07, 0.07, 0.075), (0.36, 0.37, 0.38)), ribs))
    put(bsdf.inputs["Base Color"], col)
    put(bsdf.inputs["Roughness"], mix(0.95, mix(0.7, 0.45, pale), box))
    put(bsdf.inputs["Metallic"], box * pale * 0.6)
    return mat


def facade_material(style, plant, screens, night, clock_of, colour_layer, show=None, colour=None):
    """style 0 old brick or stone, 1 small-windowed masonry, 2 piers and spandrels, 3 curtain wall,
    4 ribbon windows, 5 a glazed frame. clock_of(tree): the socket that carries the shot's time in seconds.
    show: optional function (seed, window amount, y, floor, id.x, top) -> light-show emission colour socket."""
    mat, bsdf, wall = start("facade %d%s%s%s" % (style, " plant" if plant else "", " screens" if screens else "", " dressed" if colour else ""), colour_layer, colour)
    u, y = uv(0)
    base, top = uv(1)
    seed, _ = uv(2)
    glass, _ = uv(3)
    crown_y, bay_m = uv(4)
    bay_m = mx(bay_m, 0.5)
    fh, gf, masonry = FLOOR_HEIGHT[style], (4.3 if style < 2 else 5.8), style < 3
    (lox, loy), (hix, hiy) = OPENINGS[style]
    dist = E(E.nt.nodes.new("ShaderNodeCameraData").outputs["View Distance"])

    cy = (y - gf) / fh
    idx, idy, fx, fy = floor(u), floor(cy), fract(u), fract(cy)
    r1 = hash2(idx + seed * 91.7, idy + seed * 91.7)
    r2 = hash2(idy, seed * 173.3)
    r3 = hash2(idx * 1.7 + seed * 37.1 + 11.0, idy * 1.7 + seed * 37.1 + 11.0)

    # ---- the wall's own material
    blotch = noise2(u * bay_m * 0.11 + seed * 23.0, y * 0.07)
    # rain carries dirt down a wall in streaks, and the street leaves the lowest storeys darker
    streak = smooth(0.5, 0.72, noise2(u * bay_m * 1.1 + seed * 31.0, y * 0.045, 3.0))
    grime = (0.2 if masonry else 0.09) * streak + 0.14 * (1.0 - smooth(0.0, 16.0, y))
    wall_col = cscale(wall, (0.86 + 0.28 * blotch) * (1.0 - grime))
    if masonry:
        # brick courses or stone joints, close up only (further off they would only be noise)
        fine = mn(mx(1.0 - dist / 70.0, 0.0), 1.0)
        sep = E.nt.nodes.new("ShaderNodeSeparateXYZ")
        E.nt.links.new(wall, sep.inputs[0])
        brick = (E(sep.outputs["X"]) > E(sep.outputs["Y"]) * 1.45) if style < 2 else E(0.0)  # (linear values: 1.2 ^ 2.2)
        bsx, bsy = mix(0.9, 0.215, brick), mix(0.45, 0.075, brick)
        bcy = y / bsy
        bcx = u * bay_m / bsx + 0.5 * mod(floor(bcy), 2.0)
        bfx, bfy = fract(bcx), fract(bcy)
        joint = mx(mn(bfx, 1.0 - bfx) < 0.035, mn(bfy, 1.0 - bfy) < 0.07)
        each = hash2(floor(bcx) + seed * 3.0, floor(bcy)) - 0.5
        wall_col = cscale(wall_col, 1.0 - fine * (0.3 * joint - 0.14 * each))

    # ---- openings
    opening = band(fx, lox, hix) * (band(fy, loy, hiy) if hiy < 1 else (fy > loy))
    above = y > gf
    body = (y < top - 0.9) * above if not plant else E(0.0)
    hole = opening * body
    # the glass sits back from the wall: a strip of shade under the head and down one side of each opening
    if style != 3 and not plant:
        shade = mx(fy > (min(hiy, 1.0) - 0.05), fx < lox + 0.035)
        reveal = hole * shade
        win = hole * (1.0 - shade)
    else:
        reveal, win = E(0.0), hole

    # ---- the wall face around the openings
    face, face_rough, face_metal = wall_col, E(0.88), E(0.0)
    if style < 2:
        trim = mx(band(fx, lox - 0.05, hix + 0.05) * band(fy, loy - 0.075, loy), band(fx, lox - 0.04, hix + 0.04) * band(fy, hiy, hiy + 0.07))
        face = cmix(trim * 0.85 * body, face, cmix(0.6, wall, lin((0.8, 0.77, 0.7))))
        course = mx(fy < 0.035, fy > 0.965) * (mod(idy, 4.0) < 0.5) * above
        face = cscale(face, 1.0 + 0.35 * course)
    elif style == 2:
        span = band(fx, lox, hix) * (fy < loy) * body
        face = cmix(span, face, cmix(0.4, lin((0.2, 0.2, 0.2)), cscale(wall, 0.2)))
        face_rough, face_metal = mix(face_rough, 0.42, span), span * 0.7
    elif style == 3:
        face = cmix(0.35, lin((0.5, 0.52, 0.55)), wall)
        face_rough, face_metal = E(0.38), E(0.85)
    elif style == 4:
        seam = mx(fx < 0.012, fx > 0.988)
        face = cscale(face, 1.0 - 0.3 * seam - 0.1 * (hash2(idx, seed * 5.0) - 0.5))
    else:
        mullion = mx(fx < 0.035, fx > 0.965)
        face = cscale(face, 1.0 + 0.9 * mullion)
        face_rough = mix(face_rough, 0.45, mullion)
    if masonry:
        # the cornice: a pale band, a line of shadow under it
        edge = y > top - 1.2
        under = band(y, top - 2.0, top - 1.2)
        face = cscale(face, 1.0 + 0.4 * edge - 0.55 * under)
    face = cmix(reveal, face, cscale(wall_col, 0.3))

    # ---- the glass and what is behind it
    inx, iny = (fx - lox) / (hix - lox), (fy - loy) / (min(hiy, 1.0) - loy)
    tint = cmix(glass * 0.35, (0.035, 0.05, 0.075), wall)
    day_glass = night <= 0  # by night the glass is drawn exactly as before
    if day_glass:
        # By day what a glass wall shows is the sky and its neighbours, as one picture across many panes:
        # the panes vary in slow drifts across a few bays and floors (field), never pane by pane, which
        # read as scattered lights left on.
        field = noise2(idx * 0.23 + seed * 17.0, idy * 0.11 + seed * 5.0)
        mirror = cscale(cmix(glass, (0.13, 0.16, 0.2), (0.4, 0.48, 0.56)), 1.0 + GLASS_VARIATION * 2.0 * (field - 0.5))
        g_col, g_rough, g_metal = cmix(0.82, tint, mirror), mix(0.008, 0.03, field), E(1.0)
    else:
        # Glass is seen by what it reflects: a coated curtain wall throws back half the sky, an old sash a sixth,
        # and no two panes quite the same amount.
        mirror = cscale(cmix(glass, (0.13, 0.16, 0.2), (0.4, 0.48, 0.56)), 0.72 + 0.56 * r1)
        g_col, g_rough, g_metal = cmix(0.82, tint, mirror), mix(0.012, 0.05, r3), E(1.0)  # (rougher glass stays grainy at 96 samples)
    lamp = E(1.0)  # how much of a lit room's light gets out through this bit of the opening
    # blinds drawn to different heights
    if day_glass:
        # seen through the glass (dark coated glass lets a third through), and rarer behind curtain walls;
        # the glass in front still reflects
        blind = (r3 > mix(0.42, 0.8, glass)) * (iny > 1.0 - (0.15 + 0.6 * fract(r3 * 7.0))) * (hash2(idx + 5.5, idy + seed * 50.0) > glass * 0.6)
        g_col = cmix(blind, g_col, cscale(lin((0.62, 0.6, 0.55)), (0.55 + 0.12 * (fract(iny * 22.0) > 0.5)) * mix(0.75, 0.3, glass)))
        g_rough, g_metal, lamp = mix(g_rough, 0.22, blind * 0.5), g_metal * (1.0 - 0.6 * blind), lamp * (1.0 - 0.45 * blind)
    else:
        blind = (r3 > 0.42) * (iny > 1.0 - (0.15 + 0.6 * fract(r3 * 7.0))) * (hash2(idx + 5.5, idy + seed * 50.0) > glass * 0.6)
        g_col = cmix(blind, g_col, cscale(lin((0.62, 0.6, 0.55)), 0.55 + 0.12 * (fract(iny * 22.0) > 0.5)))
        g_rough, g_metal, lamp = mix(g_rough, 0.22, blind), g_metal * (1.0 - blind), lamp * (1.0 - 0.45 * blind)
    if style == 3:
        # spandrel glass, the opaque band at each floor; a louvred plant floor every twenty storeys or so
        span = fy < 0.25
        g_col = cmix(span, g_col, cadd(cscale(wall, 0.22), cscale(tint, 0.6)))
        g_rough, lamp = mix(g_rough, 0.14, span), lamp * (1.0 - span)
        mech = (mod(idy + floor(seed * 20.0), 23.0) < 0.5) * (idy > 9.5)
        g_col = cmix(mech, g_col, cscale(lin((0.13, 0.14, 0.15)), 0.6 + 0.8 * (fract(y * 3.0) > 0.5)))
        g_rough, g_metal, lamp = mix(g_rough, 0.7, mech), g_metal * (1.0 - mech), lamp * (1.0 - mech)
    # glazing bars: a sash in old windows, a mullion in the pier-and-spandrel kind
    bars = None
    if style < 2:
        bars = mx(near(iny, 0.5, 0.03), near(inx, 0.5, 0.02) * (r3 > 0.5))
    elif style == 2:
        bars = near(inx, 0.5, 0.03)
    if bars is not None:
        g_col = cmix(bars, g_col, cscale(wall_col, 0.3))
        g_rough, g_metal, lamp = mix(g_rough, 0.6, bars), g_metal * (1.0 - bars), lamp * (1.0 - bars)

    col = cmix(win, face, g_col)
    rough, metal = mix(face_rough, g_rough, win), mix(face_metal, g_metal, win)
    spec = E(0.5)
    glow = None  # emission colour, strength included

    def add_glow(colour):
        nonlocal glow
        glow = colour if glow is None else cadd(glow, colour)

    if night > 0 and not plant:
        # rooms: some lit, the odd whole floor burning late; no two equally bright
        share = 0.07 + 0.3 * fract(seed * 13.7)
        if style >= 2:  # offices: lit in runs along a floor, a few lone ones besides
            run = noise2(idx * 0.42 + seed * 9.0, idy * 3.7 + seed * 5.0)
            lit = mx(mx(run > 0.69 - 0.32 * share, r1 > 1.0 - share * 0.35), r2 > 0.94)
        else:
            lit = mx(r1 > 1.0 - share, r2 > 0.94)
        # a room seen through its window: the back wall brightest under the ceiling, strip lights along it,
        # desks, shelves and people as dark shapes low down
        ceiling = band(iny, 0.8, 0.92) * (fract(inx * 3.0 + r1 * 5.0) < 0.72)
        things = (hash2(floor(inx * 4.0) + idx * 3.0, idy + 7.0) > 0.45) * (iny < 0.36)
        room = (0.4 + 0.75 * smooth(0.0, 0.9, iny)) * (1.0 - 0.6 * things) + 1.3 * ceiling
        cool = fract(seed * 5.1 + r2 * 0.37) > 0.62
        tone = cmix(cool, (1.0, 0.55, 0.17), (0.64, 0.79, 1.0))
        level = fract(r1 * 31.7)
        level = 0.12 + 0.88 * level * level
        # (a floor-to-ceiling pane shows far more of the room than a window in a wall: dimmer per square metre)
        add_glow(cscale(tone, win * lit * level * lamp * room * (WINDOW_GLOW * night * (0.9 if style >= 3 else 1.6))))

    # ---- plant floors at the top of modern towers: louvres
    if plant:
        slat = fract(y * 2.6) > 0.45
        louvre = cscale(cmix(0.4, lin((0.32, 0.34, 0.36)), cscale(wall, 0.22)), 0.45 + 0.75 * slat)
        col, rough, metal = cmix(above, col, louvre), mix(rough, 0.55, above), above * 0.4

    # ---- Times Square: the lower floors carry giant screens, each playing its own loop
    if screens and not plant:
        geo = E.nt.nodes.new("ShaderNodeNewGeometry")
        ps, ns = E.nt.nodes.new("ShaderNodeSeparateXYZ"), E.nt.nodes.new("ShaderNodeSeparateXYZ")
        E.nt.links.new(geo.outputs["Position"], ps.inputs[0])
        E.nt.links.new(geo.outputs["True Normal"], ns.inputs[0])
        gx, gz, nx, nz = E(ps.outputs["X"]), -1.0 * E(ps.outputs["Y"]), E(ns.outputs["X"]), -1.0 * E(ns.outputs["Y"])
        # Screens are laid out by where the wall stands, not by which building it belongs to: the map has
        # buildings whose walls lie in one plane (a tower and its base, a block and its parts), and two
        # programmes in one place show through each other. along: metres along the wall, growing to the
        # right as seen from the street; plane: which wall plane this is.
        along = gx * nz - gz * nx
        plane = floor((gx * nx + gz * nz) / 2.0 + 0.5) + floor(nx * 2.4 + 0.5) * 17.0 + floor(nz * 2.4 + 0.5) * 71.0
        pw_m = 9.0 + floor(hash2(plane, 1.0) * 4.0) * 3.0
        ph = 8.0 + 10.0 * hash2(plane, 2.0)
        pcx, pcy = along / pw_m, (y - 5.8) / ph
        pidx, pidy = floor(pcx) + plane * 3.0, floor(pcy) + plane * 7.0
        pfx, pfy = fract(pcx), fract(pcy)
        region = (y > 5.8) * (y < 25.8 + 34.0 * hash2(plane, 6.0))
        on = region * (hash2(pidx + 3.3, pidy + 3.3) > 0.2) * band(pfx, 0.025, 0.975) * band(pfy, 0.04, 0.96)
        picture = band(pfx, 0.04, 0.96) * band(pfy, 0.06, 0.94)
        kind = hash2(pidx * 1.3 + 5.0, pidy * 1.3 + 5.0)
        t = E(clock_of(E.nt))
        cut = floor(t * (0.1 + 0.16 * hash2(pidx + 9.0, pidy + 9.0)) + hash2(pidx + 4.0, pidy + 4.0) * 7.0)
        h0 = hash2(pidx + cut * 0.37 + 1.0, pidy + cut * 0.37 + 1.0)
        h1 = hash2(pidx + cut * 0.61 + 2.0, pidy + cut * 0.61 + 2.0)
        ca, cb = hue(h0, 0.84), hue(fract(h0 + 0.07 + 0.35 * (h1 > 0.6)), 0.72)
        shape = pw_m / ph
        qx, qy = (pfx - 0.5) * shape, pfy - 0.5
        # moving pictures too far off to make out: slow fields of related colour, something bright passing through
        n1 = noise2(pfx * 3.0 * shape + t * 0.18 + pidx * 3.0, pfy * 3.6 + cut * 3.1 + pidy * 3.0)
        n2 = noise2(pfx * 5.0 * shape - t * 0.12 + pidx * 5.3, pfy * 6.0 - cut * 1.7 + pidy * 2.3)
        film = cmix(smooth(0.42, 0.6, n1), cscale(ca, 0.16), cscale(cb, 0.9))
        film = cmix(smooth(0.56, 0.68, n2) * 0.85, film, (1.0, 0.95, 0.88))
        poster = None
        if ADS:
            # a poster from the sheet: repeated along a long screen or up a tall one, so its words keep their shape
            sheet = bpy.data.images.get("ads") or bpy.data.images.load(ADS)
            sheet.name = "ads"
            cols, rows = ADS_GRID
            pick = hash2(pidx + cut * 0.83 + 3.0, pidy + cut * 0.83 + 3.0)
            ci, cj = floor(pick * cols), floor(fract(pick * 53.0) * rows)
            lx = fract((pfx - 0.04) / 0.92 * mx(op("ROUND", shape), 1.0))
            ly = fract((pfy - 0.06) / 0.88 * mx(op("ROUND", 1.0 / shape), 1.0))
            if ADS_MIRROR:
                lx = 1.0 - lx
            at = E.nt.nodes.new("ShaderNodeCombineXYZ")
            put(at.inputs[0], (ci + 0.01 + 0.98 * lx) / cols)
            put(at.inputs[1], (cj + 0.01 + 0.98 * ly) / rows)
            tex = E.nt.nodes.new("ShaderNodeTexImage")
            tex.image, tex.interpolation = sheet, "Linear"
            E.nt.links.new(at.outputs[0], tex.inputs["Vector"])
            poster = tex.outputs["Color"]
        # a brand's card: a white mark on a deep colour, a line of type under it
        r = op("SQRT", qx * qx + (qy - 0.07) * (qy - 0.07))
        which = hash2(pidx + cut * 1.3 + 6.0, pidy + cut * 1.3 + 6.0)
        mark = mix(mix(band(qx, -0.26, 0.26) * band(qy, 0.0, 0.15), r < 0.17, which < 0.7), band(r, 0.11, 0.2), which < 0.4)
        words = band(pfx, 0.22, 0.78) * band(pfy, 0.17, 0.25) * (hash2(floor(pfx * 26.0), pidx + cut) > 0.35)
        card = cmix(mx(mark, words * 0.9), cscale(ca, (0.3 + 0.35 * h1) * (0.55 + 0.9 * n1)), (1.0, 1.0, 1.0))
        # rows of type crawling across a dark ground
        row_at = pfy * 4.0
        row = floor(row_at)
        x = pfx * shape * 3.0 + t * (0.2 + 0.25 * hash2(row, pidx)) * (mod(row, 2.0) * 2.0 - 1.0)
        letter = (hash2(floor(x * 5.0), row + pidy * 7.0) > 0.3) * (fract(x * 5.0) > 0.12) * band(fract(row_at), 0.22, 0.76)
        crawl = cmix(letter, (0.02, 0.02, 0.04), cmix((row > 1.5) * 0.9, (1.0, 1.0, 1.0), ca))
        # bold diagonal bands, white and one colour, sliding
        bands = cmix(fract((qx + pfy) * 1.6 - t * 0.2) > 0.5, cscale(ca, 0.8), (0.97, 0.97, 0.97))
        if poster is None:
            ad = linearised(cmix(kind < 0.9, bands, cmix(kind < 0.72, crawl, cmix(kind < 0.42, card, film))))
        else:
            ad = cmix(kind < 0.66, linearised(cmix(kind < 0.92, bands, cmix(kind < 0.8, crawl, card))), poster)
        ad = cscale(ad, picture * (2.0 - 0.5 * night))
        col, rough, metal = cmix(on, col, (0.012, 0.012, 0.014)), mix(rough, 0.3, on), metal * (1.0 - on)
        glow = cmix(on, glow if glow is not None else (0.0, 0.0, 0.0), ad)
        win = win * (1.0 - on)

    # ---- the ground floor: shop fronts, signs, doors, lobbies
    yy = y / gf
    ground = (y < gf) * (base < 0.5)
    unit = u * 0.5
    sid, sf = floor(unit), fract(unit)
    s1, s2 = hash2(sid, seed * 71.0), hash2(sid + 13.0, seed * 29.0)
    lobby = s1 > 0.78
    stone = cmix(0.35 if masonry else 0.5, wall_col, lin((0.3, 0.29, 0.28)))
    shop = band(sf, 0.07, 0.93) * band(yy, 0.09, mix(0.66, 0.8, lobby))
    board = band(sf, 0.07, 0.93) * band(yy, 0.7, 0.9) * (1.0 - lobby)
    ramp = E.nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    stops = ramp.color_ramp.elements
    for i, (at, c) in enumerate(BRANDS):
        el = stops[i] if i < 2 else stops.new(at)
        el.position, el.color = at, (*lin(c), 1.0)
    put(ramp.inputs["Fac"], hash2(sid, 5.0 + seed * 3.0))
    brand = cscale(ramp.outputs["Color"], 1.0 - 0.25 * (s2 > 0.5) * (fract(sf * 14.0) > 0.5))
    goods = (hash2(floor(sf * 9.0) + sid * 7.0, floor(yy * 5.0)) > 0.5) * (yy < 0.4)
    stock = cmix(goods, (0.012, 0.012, 0.014), cscale(linearised(hue(fract(s2 + 0.3), 0.35, 0.45)), 0.5))
    frame = mx(near(sf, 0.5, 0.012) * (s2 > 0.6), near(yy, 0.52, 0.012) * lobby)
    stock = cmix(frame, stock, (0.006, 0.006, 0.006))
    floor_col = cmix(board, cmix(shop, stone, stock), brand)
    floor_col = cscale(floor_col, 1.0 - 0.3 * (yy > 0.94))
    glazed = shop * (1.0 - frame) * (1.0 - board)
    col = cmix(ground, col, floor_col)
    rough = mix(rough, mix(mix(0.85, 0.5, board), 0.04, glazed), ground)
    metal = metal * (1.0 - ground)
    spec = mix(spec, 0.5 + 0.5 * glazed, ground)
    if glow is not None:
        glow = cscale(glow, 1.0 - ground)
    if night > 0:
        shop_tone = cmix(s2 > 0.5, (1.0, 0.79, 0.49), (0.79, 0.89, 1.0))
        # a lit shop: brightest under its ceiling lights, its goods standing dark against the back wall
        # a lit shop, seen from the street: shelves of goods in their own colours, each thing lit differently,
        # an unevenly lit back wall above them and strip lights under the ceiling; one shop in five is shut
        level = (0.3 + 0.45 * hash2(sid + 3.0, seed * 13.0)) * (1.0 - 0.85 * (hash2(sid + 9.0, seed * 41.0) < 0.2))
        rows = yy * 7.0
        cols = sf * 10.0 + floor(rows) * 0.37  # each shelf set out differently
        cell = hash2(floor(cols) + sid * 7.0, floor(rows) + 2.0)
        thing = (0.3 + 0.7 * hash2(floor(cols) + sid * 17.0, floor(rows))) * (fract(rows) > 0.16) * (fract(cols) > 0.12)
        shelves = cadd(cscale(linearised(hue(cell, 0.3, 0.8)), thing * 0.4), cscale(shop_tone, 0.1 + 0.4 * thing))
        wall_lit = cscale(shop_tone, (0.4 + 0.6 * noise2(sf * 5.0 + sid * 3.1, yy * 2.5)) * (0.35 + 0.9 * yy))
        inside = cmix(band(yy, 0.1, 0.56), wall_lit, shelves)
        inside = cadd(inside, cscale(shop_tone, band(yy, 0.6, 0.635) * (fract(sf * 4.0 + s1) < 0.55) * 2.5))
        add_glow(cscale(inside, ground * glazed * level * (WINDOW_GLOW * night)))
        add_glow(cscale(cadd(cscale(brand, 0.9), (0.02, 0.02, 0.02)), ground * board * (s2 > 0.3) * (2.2 * night)))
        # the glow at the crown of tall towers
        crown = (y > crown_y - mx(crown_y * 0.07, 6.0)) * (crown_y > 110.0) * (fract(seed * 3.3) > 0.45)
        crown_col = cmix(fract(seed * 17.0) > 0.78, (1.0, 0.83, 0.53), linearised(hue(fract(seed * 11.0), 0.5)))
        add_glow(cscale(crown_col, crown * (1.0 - win * 0.6) * (1.0 - ground) * ((0.3 + 0.45 * plant) * night)))
    if show is not None:
        panes = win * (0.55 + 0.45 * room) if night > 0 and not plant else win
        add_glow(show(seed, mx(panes, 0.8 if plant else 0.0) * (1.0 - ground) * (0.6 if style >= 3 else 1.0), y, (y - gf) / fh, idx, top))

    put(bsdf.inputs["Base Color"], col)
    put(bsdf.inputs["Roughness"], rough)
    put(bsdf.inputs["Metallic"], metal)
    put(bsdf.inputs["Specular IOR Level"], spec)
    # No two panes of glass lie in quite the same plane, so each throws back a slightly different piece of sky.
    lean = E.nt.nodes.new("ShaderNodeCombineXYZ")
    if night <= 0:
        # by day: a slow warp across the wall (as a real curtain wall's panes sag and bow a little), so a
        # reflection bends in long smooth runs; only a trace of pane-by-pane jitter
        wx = noise2(idx * 0.17 + seed * 3.0, idy * 0.31 + seed * 11.0) - 0.5
        wy = noise2(idx * 0.13 + seed * 7.0 + 5.0, idy * 0.27 + 3.0) - 0.5
        put(lean.inputs[0], wx * 2.0 + (r1 - 0.5) * 0.25)
        put(lean.inputs[1], wy * 2.0 + (r3 - 0.5) * 0.25)
        put(lean.inputs[2], (wx - wy) * 0.5)
        amount = GLASS_TILT
    else:
        put(lean.inputs[0], r1 - 0.5)
        put(lean.inputs[1], r3 - 0.5)
        put(lean.inputs[2], fract(r1 * 7.3) - 0.5)
        amount = 0.05
    tilted = E.nt.nodes.new("ShaderNodeVectorMath")
    tilted.operation = "NORMALIZE"
    E.nt.links.new(cadd(E.nt.nodes.new("ShaderNodeNewGeometry").outputs["Normal"], cscale(lean.outputs[0], win * (1.0 - ground) * amount)), tilted.inputs[0])
    E.nt.links.new(tilted.outputs[0], bsdf.inputs["Normal"])
    if glow is not None:
        put(bsdf.inputs["Emission Color"], glow)
        bsdf.inputs["Emission Strength"].default_value = 1.0
    return mat


def apply(obj, night, clock_of, waves=None):
    """Give each face of an exported building mesh its material. clock_of(node_tree) returns the socket
    that carries the shot's time (seconds) in that tree."""
    mesh = obj.data
    layer = mesh.color_attributes[0].name if mesh.color_attributes else ""
    loops = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("loop_start", loops)

    def second(name):
        data = np.empty(len(mesh.loops) * 2, dtype=np.float32)
        mesh.uv_layers[name].data.foreach_get("uv", data)
        return 1.0 - data.reshape(-1, 2)[loops, 1]

    roof = second("UVMap.002") > 0.5
    code = np.rint(second("UVMap.003")).astype(np.int32)
    key = np.where(roof, -1, code)
    # faces of a dressed landmark get their own materials: key -1000 - 2 * box (roof) / -1001 - 2 * box (walls)
    centre = np.empty(len(mesh.polygons) * 3)
    mesh.polygons.foreach_get("center", centre)
    centre = centre.reshape(-1, 3)
    dressed = {}
    for b in BOXES:
        if b["id"] not in DRESS:
            continue
        ca, sa = np.cos(b["a"]), np.sin(b["a"])
        dx, dz = centre[:, 0] - b["x"], -centre[:, 1] - b["z"]  # Blender (x, y) -> game (x, z = -y)
        along, across = dx * ca + dz * sa, -dx * sa + dz * ca
        inside = (np.abs(along) < b["L"] / 2 + 2) & (np.abs(across) < b["W"] / 2 + 2) & (centre[:, 2] < b["h"] + 25)
        if inside.any():
            k = len(dressed)
            dressed[k] = b["id"]
            key = np.where(inside, np.where(roof, -1000 - 2 * k, -1001 - 2 * k), key)
            print("[facade] dressed %s: %d faces" % (b["id"], int(inside.sum())), flush=True)
    mesh.materials.clear()
    show = facade_show(waves, clock_of) if waves else None
    index = np.zeros(len(key), dtype=np.int32)
    for slot, k in enumerate(np.unique(key)):
        k = int(k)
        if k <= -1000:
            name = dressed[(-1000 - k) // 2]
            wall_c, roof_c = DRESS[name]
            mat = roof_material(layer, roof_c) if (-1000 - k) % 2 == 0 else facade_material(0, False, False, night, clock_of, layer, show, wall_c)
        elif k < 0:
            mat = roof_material(layer)
            if waves:
                ground_show(mat, waves, clock_of, (0.17, 0.6, 1.0), 0.45)
        else:
            mat = facade_material(min(k % 8, 5), bool(k & 8), bool(k & 16), night, clock_of, layer, show)
        mesh.materials.append(mat)
        index[key == k] = slot
    mesh.polygons.foreach_set("material_index", index)
    mesh.update()
    return len(mesh.materials)
