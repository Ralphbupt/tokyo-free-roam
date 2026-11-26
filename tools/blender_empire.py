"""The top of the Empire State Building, built to measure rather than generated.

The generated model of the tower is good from a distance, but its top is sculpted rather than built:
soft, lumpy forms with the windows painted on, and, because the model was stretched to fit the block
the building stands on, a mast twice as wide one way as the other (16 m by 8 m; the real one is round).
A camera that circles the mast at a hundred metres shows all of that.

So above the setback of the 81st floor (CUT) the generated model is cut away, and this module builds
what stands there: the last two tiers of the shaft with their limestone piers and window strips, the
86th-floor deck and its pavilion, the stepped base of the mast, the mast itself (an eight-sided metal
tower with a strip of glass on each face and a stepped wing on each corner), the round 102nd floor
under its stepped dome, and the antenna. Heights follow the building (deck 320 m, top of the mast
381 m, tip 443 m); the footprint follows the generated shaft it stands on.

    cut_above(objects, CUT)             removes the generated model's own top
    build(fit, height, night)           builds the new one; fit is the model's placement in the world
"""
import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

CUT = 299.0  # metres: just above the ledge of the 81st-floor setback of the generated model
CENTRE = (1.4, -0.9)  # where the generated tower's axis stands, metres along the model's x and z (measured on it)
FLOOR = 3.72  # metres from floor to floor: 320 m to the 86th
STONE, METAL, STEEL, GLASS, WALL, PAINT, DECK, BEACON = range(8)
BOX_FACES = ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (1, 3, 7, 5), (3, 2, 6, 7), (2, 0, 4, 6))
QUARTERS = [k * math.pi / 2 for k in range(4)]


def cut_above(objects, height):
    """Deletes every vertex of these mesh objects that stands above the height (world z)."""
    for obj in objects:
        if obj.type != "MESH":
            continue
        mesh = obj.data
        co = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
        mesh.vertices.foreach_get("co", co)
        world = np.array(obj.matrix_world)
        above = co.reshape(-1, 3) @ world[2, :3] + world[2, 3] > height
        if not above.any():
            continue
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.delete(bm, geom=[v for v, gone in zip(bm.verts, above) if gone], context="VERTS")
        bm.to_mesh(mesh)
        bm.free()


class Shape:
    """Boxes, prisms and drums gathered into one mesh. Coordinates: x across the tower's short side,
    y along its long side, z the height above the street, all in metres from the tower's axis."""

    def __init__(self):
        self.bm = bmesh.new()

    def box(self, x0, x1, y0, y1, z0, z1, mat, turn=0.0):
        """A box; turn swings it about the tower's axis (radians)."""
        c, s = math.cos(turn), math.sin(turn)
        vs = [self.bm.verts.new((x * c - y * s, x * s + y * c, z)) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
        for quad in BOX_FACES:
            self.bm.faces.new([vs[i] for i in quad]).material_index = mat

    def prism(self, outline, z0, z1, mat, top=None, smooth=False):
        """A solid with the outline (anticlockwise x, y pairs) as its floor; top: another outline for its roof."""
        top = top or outline
        n = len(outline)
        low = [self.bm.verts.new((x, y, z0)) for x, y in outline]
        high = [self.bm.verts.new((x, y, z1)) for x, y in top]
        for i in range(n):
            face = self.bm.faces.new((low[i], low[(i + 1) % n], high[(i + 1) % n], high[i]))
            face.material_index, face.smooth = mat, smooth
        # the lids have corners of their own, so a rounded side does not shade round onto them
        self.bm.faces.new([self.bm.verts.new((x, y, z1)) for x, y in top]).material_index = mat
        self.bm.faces.new([self.bm.verts.new((x, y, z0)) for x, y in reversed(outline)]).material_index = mat

    def drum(self, z0, z1, radius, mat, top_radius=None, segments=48):
        ring = lambda r: [(r * math.cos(2 * math.pi * i / segments), r * math.sin(2 * math.pi * i / segments)) for i in range(segments)]
        self.prism(ring(radius), z0, z1, mat, top=ring(radius if top_radius is None else top_radius), smooth=True)

    def mesh(self, name):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        return mesh


def sides(half_x, half_y):
    """The four walls of a block as (distance of the wall from the axis, half its length, turn):
    each is described as standing at +x and running along y, then swung into place."""
    return ((half_x, half_y, 0.0), (half_y, half_x, math.pi / 2), (half_x, half_y, math.pi), (half_y, half_x, 1.5 * math.pi))


def tier(s, half_x, half_y, z0, z1, finial=1.4, bay=2.6):
    """A block of the shaft: a wall of windows and metal panels behind limestone piers that run its
    whole height and end above the roof in the stepped finials of the building's crown."""
    inner = 0.45  # how far the window wall stands behind the faces of the piers
    s.box(-half_x + inner, half_x - inner, -half_y + inner, half_y - inner, z0, z1 - 0.9, WALL)
    s.box(-half_x + 0.2, half_x - 0.2, -half_y + 0.2, half_y - 0.2, z1 - 0.9, z1, STONE)  # the band under the roof, and the roof
    for half, length, turn in sides(half_x, half_y):
        n = max(2, round(2 * length / bay))
        step = 2 * length / n
        for i in range(n + 1):
            y = -length + i * step
            w = 1.7 if i in (0, n) else 0.42  # the corners are solid stone
            lo, hi = max(y - w, -length), min(y + w, length)
            s.box(half - inner - 0.05, half, lo, hi, z0, z1 + finial * 0.55, STONE, turn)
            s.box(half - inner - 0.05, half - 0.13, lo + (hi - lo) * 0.22, hi - (hi - lo) * 0.22, z1 + finial * 0.55, z1 + finial, STONE, turn)
        for i in range(n):  # a steel mullion up the middle of each bay
            y = -length + (i + 0.5) * step
            s.box(half - inner, half - inner + 0.2, y - 0.06, y + 0.06, z0, z1 - 0.9, STEEL, turn)


def block(s, half_x, half_y, z0, z1, mat=STONE, lip=0.25):
    """A plain block with a projecting band along its top."""
    s.box(-half_x, half_x, -half_y, half_y, z0, z1, mat)
    s.box(-half_x - lip, half_x + lip, -half_y - lip, half_y + lip, z1 - 0.45, z1 - 0.05, mat)  # below the top: two faces in one plane shadow each other black


def fence(s, half_x, half_y, z, height=2.7, gap=1.5):
    """The observation deck's fence: steel posts and two rails, set in from the edge."""
    for half, length, turn in sides(half_x, half_y):
        n = round(2 * length / gap)
        for i in range(n + 1):
            y = -length + i * 2 * length / n
            s.box(half - 0.07, half, y - 0.035, y + 0.035, z, z + height, STEEL, turn)
        for rail in (0.5, 1.0):
            s.box(half - 0.06, half - 0.01, -length, length, z + height * rail - 0.06, z + height * rail, STEEL, turn)


def octagon(half, chamfer):
    a, b = half, half - chamfer
    return [(a, -b), (a, b), (b, a), (-b, a), (-a, b), (-a, -b), (-b, -a), (b, -a)]


def mast(s, z0, z1):
    """The mooring mast: eight-sided, metal-clad, a strip of glass up each of its four faces and a
    stepped wing on each of its four corners."""
    half, chamfer = 4.7, 1.5
    s.prism(octagon(half, chamfer), z0, z1, METAL)
    for turn in QUARTERS:
        s.box(half - 0.3, half + 0.04, -1.7, 1.7, z0 + 1.5, z1 - 2.0, GLASS, turn)  # the glass
        for y in (-1.7, -0.57, 0.57, 1.7):  # its frame and two mullions
            w = 0.11 if abs(y) > 1 else 0.06
            s.box(half, half + 0.26, y - w, y + w, z0 + 1.5, z1 - 2.0, STEEL, turn)
        z = z0 + 1.5
        while z < z1 - 2.0:  # transoms
            s.box(half, half + 0.16, -1.7, 1.7, z - 0.07, z + 0.07, STEEL, turn)
            z += 3.3
        for y in (2.15, 2.6, 3.05):  # fluting on either side of the glass
            for side in (-1, 1):
                s.box(half - 0.1, half + 0.2, side * y - 0.13, side * y + 0.13, z0, z1 - 0.6, METAL, turn)
    reach = (2 * half - chamfer) / math.sqrt(2)  # from the axis to the middle of a corner face
    rise = z1 - z0
    steps = ((0.00, 0.2, 4.6), (0.2, 0.34, 3.8), (0.34, 0.46, 3.05), (0.46, 0.56, 2.35), (0.56, 0.65, 1.7), (0.65, 0.73, 1.1), (0.73, 0.8, 0.6))
    for turn in (q + math.pi / 4 for q in QUARTERS):
        for lo, hi, out in steps:
            s.box(reach - 0.5, reach + out, -0.55, 0.55, z0 + lo * rise, z0 + hi * rise, METAL, turn)  # the wing's blade
            s.box(reach - 0.5, reach + out * 0.55, -1.25, 1.25, z0 + lo * rise, z0 + hi * rise - 1.3, METAL, turn)  # its shoulder
        s.box(reach - 0.5, reach + 0.3, -0.9, 0.9, z0 + 0.8 * rise, z1 - 0.6, METAL, turn)


def cap(s, z0):
    """The round 102nd floor and the stepped dome over it. Returns the height the antenna starts from."""
    s.drum(z0, z0 + 0.7, 5.9, METAL)
    s.drum(z0 + 0.7, z0 + 2.6, 5.45, METAL)
    s.drum(z0 + 2.6, z0 + 6.4, 5.0, GLASS)
    for i in range(24):  # the ring of windows
        s.box(5.0, 5.18, -0.09, 0.09, z0 + 2.6, z0 + 6.4, STEEL, 2 * math.pi * i / 24)
    for z in (z0 + 2.6, z0 + 4.5):
        s.drum(z - 0.07, z + 0.07, 5.12, STEEL)
    z = z0 + 6.4
    for height, radius in ((0.7, 5.5), (1.2, 4.7), (1.1, 3.9), (1.0, 3.1), (0.9, 2.3)):
        s.drum(z, z + height, radius, METAL)
        z += height
    return z


def antenna(s, z0, tip):
    """The broadcast antenna: a thick lower stage ringed with panel aerials, a slimmer stage of crossed
    fins, a thin top stage, and the rod and beacon."""
    span = tip - z0
    a, b, c = z0 + span * 0.19, z0 + span * 0.62, z0 + span * 0.91
    s.drum(z0, a, 1.25, PAINT, segments=24)
    z, k = z0 + 0.9, 0
    while z + 2.0 < a:
        s.drum(z - 0.35, z - 0.17, 1.55, PAINT, segments=24)
        for i in range(8):
            s.box(1.62, 1.74, -0.48, 0.48, z, z + 1.9, PAINT, 2 * math.pi * (i + 0.5 * (k % 2)) / 8)
            s.box(1.2, 1.64, -0.04, 0.04, z + 0.9, z + 1.0, STEEL, 2 * math.pi * (i + 0.5 * (k % 2)) / 8)
        z, k = z + 2.8, k + 1
    s.drum(a, b, 0.62, PAINT, segments=20)
    z, k = a + 1.2, 0
    while z + 0.2 < b:  # rows of rods, each row turned an eighth from the last
        for turn in (0.0, math.pi / 2):
            s.box(-1.5, 1.5, -0.04, 0.04, z, z + 0.08, STEEL, turn + (math.pi / 4) * (k % 2))
        if k % 4 == 0:
            s.drum(z - 0.3, z - 0.18, 0.8, PAINT, segments=20)
        z, k = z + 1.15, k + 1
    s.drum(b, c, 0.33, PAINT, segments=16)
    z = b + 2.0
    while z < c:
        s.drum(z, z + 0.12, 0.55, PAINT, segments=16)
        z += 3.0
    s.drum(c, tip, 0.1, STEEL, segments=12)
    s.drum(c - 0.5, c, 0.34, BEACON, segments=16)


# ------------------------------------------------------------------ materials
def _material(name, colour, roughness, metallic=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*colour, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return mat, mat.node_tree, bsdf


def _noise(nt, scale, stretch=(1.0, 1.0, 1.0), detail=3.0):
    """Noise laid over the building in its own metres. Returns the socket of a value around 0.5."""
    coords, mapping, noise = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeMapping"), nt.nodes.new("ShaderNodeTexNoise")
    mapping.inputs["Scale"].default_value = stretch
    noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = scale, detail
    nt.links.new(coords.outputs["Object"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
    return noise.outputs["Fac"]


def _ramp(nt, value, lo, hi, a, b):
    """a where the value is at or below lo, b at or above hi, as a colour or a number."""
    ramp = nt.nodes.new("ShaderNodeMapRange")
    ramp.data_type = "FLOAT_VECTOR" if isinstance(a, tuple) else "FLOAT"
    names = ("Vector", "From Min", "From Max", "To Min", "To Max") if isinstance(a, tuple) else ("Value", "From Min", "From Max", "To Min", "To Max")
    first = 6 if isinstance(a, tuple) else 0  # the vector sockets follow the float ones
    sockets = [ramp.inputs[first + i] for i in range(5)]
    nt.links.new(value, sockets[0])
    for sock, v in zip(sockets[1:], (lo, hi, a, b)):
        sock.default_value = (v, v, v) if isinstance(a, tuple) and not isinstance(v, tuple) else v
    return ramp.outputs["Vector" if isinstance(a, tuple) else "Result"]


def _floodlit(nt, bsdf, colour, night, height, gain=0.5):
    """Night: lit from below the crown as the tower is, stronger towards the top (as the generated landmarks are).
    gain: these surfaces are paler than the generated shaft's texture, so the same light would burn them out to a
    flat white against it; with it the top reads a step brighter than the shaft and keeps its relief."""
    if night <= 0:
        return
    geo, sep = nt.nodes.new("ShaderNodeNewGeometry"), nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Position"], sep.inputs[0])
    rise = nt.nodes.new("ShaderNodeMapRange")
    rise.interpolation_type = "SMOOTHSTEP"
    rise.inputs["From Min"].default_value, rise.inputs["From Max"].default_value = 0.42 * height, 0.9 * height
    rise.inputs["To Min"].default_value, rise.inputs["To Max"].default_value = 0.22 * night * gain, 1.5 * night * gain
    nt.links.new(sep.outputs["Z"], rise.inputs["Value"])
    tint = nt.nodes.new("ShaderNodeMix")
    tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
    tint.inputs[0].default_value = 1.0
    tint.inputs[7].default_value = (1.0, 0.8, 0.52, 1.0)
    if isinstance(colour, tuple):
        tint.inputs[6].default_value = (*colour, 1.0)
    else:
        nt.links.new(colour, tint.inputs[6])
    nt.links.new(tint.outputs[2], bsdf.inputs["Emission Color"])
    nt.links.new(rise.outputs["Result"], bsdf.inputs["Emission Strength"])


def materials(night, height):
    """The eight surfaces, in the order of the indices at the top of this file."""
    made = []

    # Indiana limestone: pale warm grey, mottled, streaked darker by eighty years of rain
    mat, nt, bsdf = _material("Empire limestone", (0.4, 0.39, 0.37), 0.86)
    mottle = _ramp(nt, _noise(nt, 0.35), 0.3, 0.7, (0.33, 0.32, 0.3), (0.43, 0.42, 0.39))
    streak = _ramp(nt, _noise(nt, 1.6, (1.0, 1.0, 0.035)), 0.42, 0.75, (1.0, 1.0, 1.0), (0.8, 0.79, 0.77))
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
    mix.inputs[0].default_value = 1.0
    nt.links.new(mottle, mix.inputs[6])
    nt.links.new(streak, mix.inputs[7])
    nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = 0.4, 0.02
    nt.links.new(_noise(nt, 9.0, detail=5.0), bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    _floodlit(nt, bsdf, mix.outputs[2], night, height)
    made.append(mat)

    # the mast's cladding: aluminium, weathered matt, a little uneven from panel to panel
    mat, nt, bsdf = _material("Empire aluminium", (0.56, 0.57, 0.58), 0.5, 1.0)
    nt.links.new(_ramp(nt, _noise(nt, 0.8, (1.0, 1.0, 0.12)), 0.3, 0.7, 0.42, 0.62), bsdf.inputs["Roughness"])
    nt.links.new(_ramp(nt, _noise(nt, 0.25), 0.3, 0.7, (0.5, 0.51, 0.52), (0.62, 0.63, 0.64)), bsdf.inputs["Base Color"])
    _floodlit(nt, bsdf, (0.56, 0.57, 0.58), night, height, 0.5)
    made.append(mat)

    mat, nt, bsdf = _material("Empire steel", (0.55, 0.56, 0.57), 0.3, 1.0)  # chrome-nickel steel: mullions, frames, rails
    _floodlit(nt, bsdf, (0.55, 0.56, 0.57), night, height, 0.36)
    made.append(mat)

    mat, nt, bsdf = _material("Empire glass", (0.012, 0.018, 0.022), 0.03)  # dark from outside by day, mirroring the sky
    bsdf.inputs["Specular IOR Level"].default_value = 1.0
    if night > 0:  # the mast is lit from within
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.86, 0.62, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.3 * night
    made.append(mat)

    # the wall behind the piers: on each floor a band of window over a band of metal panel
    mat, nt, bsdf = _material("Empire window wall", (0.012, 0.018, 0.022), 0.03)
    bsdf.inputs["Specular IOR Level"].default_value = 1.0
    coords, sep = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(coords.outputs["Object"], sep.inputs[0])
    level = nt.nodes.new("ShaderNodeMath")
    level.operation = "FRACT"
    scaled = nt.nodes.new("ShaderNodeMath")
    scaled.operation = "MULTIPLY_ADD"
    scaled.inputs[1].default_value, scaled.inputs[2].default_value = 1.0 / FLOOR, 0.63  # 320 m is a floor line
    nt.links.new(sep.outputs["Z"], scaled.inputs[0])
    nt.links.new(scaled.outputs[0], level.inputs[0])
    panel = nt.nodes.new("ShaderNodeMath")  # 1 on the panel (the lower 45% of each floor), 0 on the window
    panel.operation = "LESS_THAN"
    panel.inputs[1].default_value = 0.45
    nt.links.new(level.outputs[0], panel.inputs[0])
    for name, glass, metal in (("Base Color", (0.012, 0.018, 0.022), (0.36, 0.37, 0.38)), ("Roughness", 0.03, 0.45), ("Metallic", 0.0, 1.0)):
        nt.links.new(_ramp(nt, panel.outputs[0], 0.0, 1.0, glass, metal), bsdf.inputs[name])
    if night > 0:  # one room in five is lit, each bay and floor for itself (more, and the top turns into a chequerboard over a dark shaft)
        cell, snap, white = nt.nodes.new("ShaderNodeVectorMath"), nt.nodes.new("ShaderNodeVectorMath"), nt.nodes.new("ShaderNodeTexWhiteNoise")
        cell.operation, snap.operation = "DIVIDE", "FLOOR"
        cell.inputs[1].default_value = (1.45, 1.45, FLOOR)
        nt.links.new(coords.outputs["Object"], cell.inputs[0])
        nt.links.new(cell.outputs[0], snap.inputs[0])
        nt.links.new(snap.outputs[0], white.inputs["Vector"])
        lit = nt.nodes.new("ShaderNodeMath")
        lit.operation = "GREATER_THAN"
        lit.inputs[1].default_value = 0.8
        nt.links.new(white.outputs["Value"], lit.inputs[0])
        window = nt.nodes.new("ShaderNodeMath")
        window.operation = "SUBTRACT"
        window.inputs[0].default_value = 1.0
        nt.links.new(panel.outputs[0], window.inputs[1])
        strength = nt.nodes.new("ShaderNodeMath")
        strength.operation = "MULTIPLY"
        nt.links.new(lit.outputs[0], strength.inputs[0])
        nt.links.new(window.outputs[0], strength.inputs[1])
        scale = nt.nodes.new("ShaderNodeMath")
        scale.operation = "MULTIPLY"
        scale.inputs[1].default_value = 1.2 * night
        nt.links.new(strength.outputs[0], scale.inputs[0])
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.8, 0.52, 1.0)
        nt.links.new(scale.outputs[0], bsdf.inputs["Emission Strength"])
    made.append(mat)

    mat, nt, bsdf = _material("Empire antenna paint", (0.46, 0.46, 0.45), 0.55)
    _floodlit(nt, bsdf, (0.46, 0.46, 0.45), night, height)
    made.append(mat)

    made.append(_material("Empire deck", (0.2, 0.2, 0.19), 0.9)[0])

    mat, nt, bsdf = _material("Empire beacon", (0.3, 0.02, 0.02), 0.4)
    bsdf.inputs["Emission Color"].default_value = (1.0, 0.05, 0.03, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 1.0 + 11.0 * night
    made.append(mat)
    return made


def build(fit, height, night):
    """Builds the top on the generated tower. fit: that model's placement in the world (a 4x4);
    height: the tower's full height in metres, to the tip of the antenna."""
    turn = fit.to_3x3()
    across, along = turn @ Vector((1, 0, 0)), turn @ Vector((0, -1, 0))  # the model's x and z (glTF's +z is Blender's -y)
    across.z = along.z = 0.0
    across.normalize()
    along.normalize()
    foot = fit.translation + across * CENTRE[0] + along * CENTRE[1]
    if across.cross(along).z < 0:  # keep the frame right-handed; what is built here is the same both ways round
        along = -along

    s = Shape()
    deck = 86 * FLOOR  # 320 m
    # a plinth round the foot of the new work hides the ragged edge the cut leaves on the generated model
    s.box(-14.55, 14.55, -25.95, 25.95, CUT - 2.0, CUT + 0.6, STONE)
    tier(s, 14.4, 25.8, CUT, deck - 8.4)  # floors 81 to 83
    tier(s, 13.2, 24.2, deck - 8.4, deck, finial=1.3)  # floors 84 and 85; its roof is the open deck
    s.box(-12.7, 12.7, -23.7, 23.7, deck, deck + 0.05, DECK)
    fence(s, 12.6, 23.6, deck)
    tier(s, 9.6, 17.6, deck, deck + 9.3, finial=1.1, bay=2.6)  # the pavilion on the deck: floors 86 and 87
    block(s, 7.6, 11.0, deck + 9.3, deck + 13.4)
    s.prism(octagon(6.4, 2.0), deck + 13.4, deck + 16.9, STONE)
    s.prism(octagon(6.65, 2.1), deck + 16.6, deck + 17.0, METAL)
    shaft_top = height * 0.836  # 370 m of 443
    mast(s, deck + 17.0, shaft_top)
    antenna(s, cap(s, shaft_top), height)

    obj = bpy.data.objects.new("Empire State top", s.mesh("Empire State top"))
    for mat in materials(night, height):
        obj.data.materials.append(mat)
    obj.matrix_world = Matrix((
        (across.x, along.x, 0.0, foot.x),
        (across.y, along.y, 0.0, foot.y),
        (0.0, 0.0, 1.0, 0.0),
        (0.0, 0.0, 0.0, 1.0),
    ))
    bpy.context.scene.collection.objects.link(obj)
    return obj
