"""The player's mecha in a Blender shot (the mecha film: tools/mecha-film.mjs).

tools/blender_scene.py loads this with --mecha <bake.json> (export/<area>/mecha/NN-<shot>.json, from
`node tools/mecha-film.mjs bake`), next to --shot <the same shot baked by tools/bake-shots.mjs>. Without
--mecha nothing here runs.

What it builds, from the game's own data:
  - the armour: export/mecha/model.json (`node tools/mecha-film.mjs model`): the game's near-detail mecha,
    16 parts in model space, with per-vertex paint, glow, finish and accent. One object per part, moved by
    the part's matrix of every frame (keyed, so Cycles blurs the motion);
  - the thrusters' fire: per back thruster a mantle (tinted with the mecha's colour) and a white-blue core,
    and a small flame at each calf, shaped as the game's (a lathe, the same profile), emissive and additive,
    and a real orange-blue light where the fire spills on the back and legs;
  - the visor and core: emissive from the mesh's glow, plus a small light each;
  - the wing-tip trails, as the film draws them (tools/mecha-driver.js filmTrails, not the game's long ribbons):
    the tips' path over the last --mecha-trail-life seconds (the bake's `tip` of the frames before), thin,
    tapered to a point, white at the tip cooling to cyan, fading, facing the camera;
  - the unfolding flash: a ring of light in the mecha's colour round the seat, and a light;
  - the film's light (the bake's "fx", as tools/mecha-driver.js lights it in the browser): a key from
    fx.keyFrom (camera right, up, back) and a rim from behind, both area lights that light the mecha only
    (light linking), at --mecha-key / --mecha-rim watts times fx.key / fx.rim.

Axes: the bake is in game axes (+x east, +y up, +z south). Each object's matrix is GAME_TO_BLENDER @ M, the
mesh staying in game model space; the trails are built straight in Blender axes.
"""
import base64
import json
import math
import os

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

GAME_TO_BLENDER = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
FLAME_COOL = (0.14, 0.69, 1.0)  # src/mecha.js: the mantle's gas, mixed 18 % towards the mecha's colour
FLAME_CORE = (0.72, 0.98, 1.0)
FLAME_TAIL = (0.13, 0.29, 1.0)  # what the gas cools to along the jet
TRAIL = 26


def bv(v):
    """A game-axes point as a Blender Vector."""
    return Vector((v[0], -v[2], v[1]))


def lin(c):
    """sRGB (0..1) to linear, as blender_scene.py's lin3 does for the game's colours."""
    return tuple(max(float(v), 0.0) ** 2.2 for v in c)


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def mix(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def b64(text, dtype):
    return np.frombuffer(base64.b64decode(text), dtype=dtype)


def row_matrix(m, p):
    """Part p's 4x4 matrix (game axes) from a frame's m: 16 x 12 numbers, the top three rows."""
    r = m[p * 12:(p + 1) * 12]
    return Matrix((r[0:4], r[4:8], r[8:12], (0, 0, 0, 1)))


def frame_matrix(at, d, length, radius):
    """The game's flame frame (src/mecha.js MechaSystem.flame): +y along the jet, scaled (radius, length,
    radius), at `at`; returned in Blender axes."""
    d = Vector(d)
    if d.length < 1e-6:
        d = Vector((0, -1, 0))
    d.normalize()
    u = Vector((0, 1, 0)) if abs(d.y) < 0.9 else Vector((1, 0, 0))
    x = u.cross(d).normalized()
    z = d.cross(x)
    m = Matrix((
        (x.x * radius, d.x * length, z.x * radius, at[0]),
        (x.y * radius, d.y * length, z.y * radius, at[1]),
        (x.z * radius, d.z * length, z.z * radius, at[2]),
        (0, 0, 0, 1),
    ))
    return GAME_TO_BLENDER @ m


def node(nt, kind, location=(0, 0), **inputs):
    n = nt.nodes.new(kind)
    n.location = location
    for k, v in inputs.items():
        n.inputs[k].default_value = v
    return n


def math_node(nt, op, a, b=None, clamp=False):
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    n.use_clamp = clamp
    for i, v in enumerate((a, b)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            n.inputs[i].default_value = v
        else:
            nt.links.new(v, n.inputs[i])
    return n.outputs[0]


def attribute(nt, name, kind="GEOMETRY"):
    n = nt.nodes.new("ShaderNodeAttribute")
    n.attribute_type = kind
    n.attribute_name = name
    return n


class Mecha:
    """Builds the mecha for one baked shot; key() keys its motion, pose(i) sets frame i's lights and trails."""

    def __init__(self, bake_file, scene, night=1.0, glow=6.0, flame=12.0, light=250.0, trail=10.0, log=print, key=600.0, rim=900.0, wear=1.0, trail_life=0.12, trail_width=0.045, paint_gamma=2.2):
        self.scene, self.night, self.log = scene, float(night), log
        self.bake = json.load(open(bake_file))
        self.frames = self.bake["frame"]
        model_file = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(bake_file)), self.bake["model"]))
        self.model = json.load(open(model_file))
        self.colour = lin(hex_rgb(self.bake.get("colour") or self.model.get("colour") or "#ff8a3d"))
        self.glow, self.flame_k, self.light_k, self.trail_k = glow, flame, light, trail
        self.fx, self.key_k, self.rim_k, self.wear = self.bake.get("fx") or {}, key, rim, wear
        self.trail_life, self.trail_width, self.paint_gamma = trail_life, trail_width, paint_gamma
        self.collection = bpy.data.collections.new("Mecha")
        scene.collection.children.link(self.collection)
        self.armour = self._armour_material()
        self.parts = [self._part(p) for p in self.model["parts"]]
        self._flame_mesh = self._lathe()
        tint = mix(FLAME_COOL, hex_rgb(self.bake.get("colour", "#ff8a3d")), 0.18)
        # (kind, which, length x, radius, brightness x, colour): src/mecha.js MechaSystem.draw
        self.flames = []
        for k in (0, 1):
            self.flames.append(self._flame("mecha flame mantle %d" % k, ("nozzle", k, 1.0, 0.21, 0.9), tint))
            self.flames.append(self._flame("mecha flame core %d" % k, ("nozzle", k, 0.55, 0.11, 1.6), FLAME_CORE))
        for k in (0, 1):
            self.flames.append(self._flame("mecha flame calf %d" % k, ("boot", k, None, 0.1, 0.8), tint))
        self.spill = self._light("mecha fire light", (0.35, 0.62, 1.0), 0.6)
        self.core_light = self._light("mecha core light", (0.1, 0.78, 1.0), 0.15)
        self.eye_light = self._light("mecha eye light", (0.12, 0.81, 1.0), 0.1)
        self.flash_light = self._light("mecha flash light", self.colour, 0.5)
        self.ring = self._ring()
        self.trail = self._trail_object()
        self.key_light = self._film_light("mecha film key", 8.0)
        self.rim_light = self._film_light("mecha film rim", 6.0)
        self.keyed = False

    # ------------------------------------------------------------------ materials
    def _armour_material(self):
        """Paint mixed to the mecha's colour by `accent`; `finish` 0 matte rubber .. 0.49 clear-coated paint ..
        0.92 bare steel; glow (and the accents' glow in the mecha's colour) as emission."""
        m = bpy.data.materials.new("mecha armour")
        m.use_nodes = True
        nt = m.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        paint, glow = attribute(nt, "paint"), attribute(nt, "glow")
        finish = attribute(nt, "finish").outputs["Fac"]
        accent = attribute(nt, "accent").outputs["Fac"]
        accent_glow = attribute(nt, "accentGlow").outputs["Fac"]
        own = node(nt, "ShaderNodeRGB")
        own.outputs[0].default_value = (*self.colour, 1)
        base = node(nt, "ShaderNodeMix")
        base.data_type = "RGBA"
        nt.links.new(accent, base.inputs["Factor"])
        nt.links.new(paint.outputs["Color"], base.inputs[6])
        nt.links.new(own.outputs[0], base.inputs[7])
        # rounded edges (the low-poly plates catch a line of light along them) and paint worn off them: where
        # the bevelled normal leaves the face's, the paint goes to bare, scuffed steel
        bevel = node(nt, "ShaderNodeBevel")
        bevel.inputs["Radius"].default_value = 0.025
        bevel.samples = 6
        geo = node(nt, "ShaderNodeNewGeometry")
        dot = nt.nodes.new("ShaderNodeVectorMath")
        dot.operation = "DOT_PRODUCT"
        nt.links.new(bevel.outputs["Normal"], dot.inputs[0])
        nt.links.new(geo.outputs["Normal"], dot.inputs[1])
        noise = node(nt, "ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 9.0
        edge = math_node(nt, "MULTIPLY", math_node(nt, "SUBTRACT", 1.0, dot.outputs["Value"]), 14.0 * self.wear, clamp=True)
        wear = math_node(nt, "MULTIPLY", edge, math_node(nt, "MULTIPLY", noise.outputs["Fac"], 1.6), clamp=True)
        nt.links.new(bevel.outputs["Normal"], bsdf.inputs["Normal"])
        worn = node(nt, "ShaderNodeMix")
        worn.data_type = "RGBA"
        nt.links.new(wear, worn.inputs["Factor"])
        nt.links.new(base.outputs[2], worn.inputs[6])
        worn.inputs[7].default_value = (0.42, 0.43, 0.45, 1)
        nt.links.new(worn.outputs[2], bsdf.inputs["Base Color"])
        # bare metal above about 0.7 (and where worn); rough rubber at 0, glossy steel and paint higher up
        metal = math_node(nt, "MULTIPLY", math_node(nt, "SUBTRACT", finish, 0.62), 4.0, clamp=True)
        nt.links.new(math_node(nt, "MAXIMUM", metal, math_node(nt, "MULTIPLY", wear, 0.9)), bsdf.inputs["Metallic"])
        nt.links.new(math_node(nt, "SUBTRACT", 0.8, math_node(nt, "MULTIPLY", finish, 0.62)), bsdf.inputs["Roughness"])
        # a clear coat on the painted panels (finish near 0.49)
        coat = math_node(nt, "SUBTRACT", 1.0, math_node(nt, "MULTIPLY", math_node(nt, "ABSOLUTE", math_node(nt, "SUBTRACT", finish, 0.49)), 7.0), clamp=True)
        nt.links.new(coat, bsdf.inputs["Coat Weight"])
        bsdf.inputs["Coat Roughness"].default_value = 0.06
        # emission: glow + accentGlow x the mecha's colour (src/avatars.js: vGlow), stronger at night
        accent_light = node(nt, "ShaderNodeMix")
        accent_light.data_type = "RGBA"
        accent_light.blend_type = "MULTIPLY"
        accent_light.inputs["Factor"].default_value = 1.0
        nt.links.new(own.outputs[0], accent_light.inputs[6])
        scale = node(nt, "ShaderNodeCombineColor")
        for i in range(3):
            nt.links.new(accent_glow, scale.inputs[i])
        nt.links.new(scale.outputs[0], accent_light.inputs[7])
        total = node(nt, "ShaderNodeMix")
        total.data_type = "RGBA"
        total.blend_type = "ADD"
        total.inputs["Factor"].default_value = 1.0
        nt.links.new(glow.outputs["Color"], total.inputs[6])
        nt.links.new(accent_light.outputs[2], total.inputs[7])
        nt.links.new(total.outputs[2], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = self.glow * (0.12 + 0.88 * self.night)
        return m

    def _flame_material(self, name, colour):
        """The game's flame shader: brightest at the nozzle and face-on, cooling to blue along the jet, added
        to what is behind it (no shadow, no blocking)."""
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = node(nt, "ShaderNodeOutputMaterial", (900, 0))
        coords = node(nt, "ShaderNodeTexCoord")
        sep = node(nt, "ShaderNodeSeparateXYZ")
        nt.links.new(coords.outputs["Object"], sep.inputs[0])
        t = sep.outputs["Y"]  # 0 at the nozzle, 1 at the tip (the lathe's axis)
        along = math_node(nt, "POWER", math_node(nt, "SUBTRACT", 1.0, t, clamp=True), 1.45)
        facing = node(nt, "ShaderNodeLayerWeight", Blend=0.5)
        body = math_node(nt, "POWER", math_node(nt, "SUBTRACT", 1.0, facing.outputs["Facing"], clamp=True), 1.3)
        cool = node(nt, "ShaderNodeMapRange")
        cool.interpolation_type = "SMOOTHSTEP"
        cool.inputs["From Min"].default_value, cool.inputs["From Max"].default_value = 0.12, 0.88
        nt.links.new(t, cool.inputs["Value"])
        gas = node(nt, "ShaderNodeMix")
        gas.data_type = "RGBA"
        nt.links.new(cool.outputs[0], gas.inputs["Factor"])
        gas.inputs[6].default_value = (*lin(colour), 1)
        gas.inputs[7].default_value = (*lin(FLAME_TAIL), 1)
        bright = attribute(nt, "bright", "OBJECT").outputs["Fac"]  # the frame's brightness x the layer's
        k = math_node(nt, "MULTIPLY", math_node(nt, "MULTIPLY", along, body), bright)
        emit = node(nt, "ShaderNodeEmission")
        nt.links.new(gas.outputs[2], emit.inputs["Color"])
        nt.links.new(math_node(nt, "MULTIPLY", k, self.flame_k), emit.inputs["Strength"])
        clear = node(nt, "ShaderNodeBsdfTransparent")
        add = node(nt, "ShaderNodeAddShader")
        nt.links.new(clear.outputs[0], add.inputs[0])
        nt.links.new(emit.outputs[0], add.inputs[1])
        nt.links.new(add.outputs[0], out.inputs["Surface"])
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
        return m

    def _emit_material(self, name, colour, strength_attr="bright"):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = node(nt, "ShaderNodeOutputMaterial", (600, 0))
        emit = node(nt, "ShaderNodeEmission")
        colour_attr = attribute(nt, "tint", "OBJECT")
        nt.links.new(colour_attr.outputs["Color"], emit.inputs["Color"])
        nt.links.new(attribute(nt, strength_attr, "OBJECT").outputs["Fac"], emit.inputs["Strength"])
        clear = node(nt, "ShaderNodeBsdfTransparent")
        add = node(nt, "ShaderNodeAddShader")
        nt.links.new(clear.outputs[0], add.inputs[0])
        nt.links.new(emit.outputs[0], add.inputs[1])
        nt.links.new(add.outputs[0], out.inputs["Surface"])
        return m

    # ------------------------------------------------------------------ objects
    def _link(self, obj, shadow=True):
        self.collection.objects.link(obj)
        if not shadow:
            obj.visible_shadow = False
        obj.rotation_mode = "QUATERNION"
        return obj

    def _part(self, part):
        pos = b64(part["position"], "<f4").reshape(-1, 3)
        nor = b64(part["normal"], "<f4").reshape(-1, 3)
        idx = b64(part["index"], "<u4").reshape(-1, 3)
        me = bpy.data.meshes.new("mecha " + part["name"])
        me.from_pydata(pos.tolist(), [], idx.tolist())
        me.normals_split_custom_set_from_vertices(nor.tolist())
        n = len(pos)
        for key, src in (("paint", "colour"), ("glow", "glow")):
            rgb = b64(part[src], "<f4").reshape(-1, 3).astype(np.float64)
            if key == "paint":
                rgb = np.maximum(rgb, 0.0) ** self.paint_gamma  # (the game's colours are sRGB fractions shown as they are; 2.2 makes its navy plates near black at night, where the game reads them mid blue)
            rgba = np.ones((n, 4))
            rgba[:, :3] = rgb
            me.attributes.new(key, "FLOAT_COLOR", "POINT").data.foreach_set("color", rgba.ravel())
        for key in ("finish", "accent", "accentGlow"):
            me.attributes.new(key, "FLOAT", "POINT").data.foreach_set("value", b64(part[key], "<f4").astype(np.float64))
        me.materials.append(self.armour)
        me.validate()
        return self._link(bpy.data.objects.new("mecha " + part["name"], me))

    def _lathe(self):
        """src/mecha.js flameGeometry: 17 rings along +y, 14 round."""
        verts, faces, rings, seg = [], [], 17, 14
        for i in range(rings):
            t = i / (rings - 1)
            r = max(0.001, math.sin(min(1.0, t * 3.2 + 0.25) * math.pi / 2) * (1 - t) ** 0.8)
            for j in range(seg):
                a = 2 * math.pi * j / seg
                verts.append((r * math.sin(a), t, r * math.cos(a)))
        for i in range(rings - 1):
            for j in range(seg):
                a, b = i * seg + j, i * seg + (j + 1) % seg
                faces.append((a, b, b + seg, a + seg))
        me = bpy.data.meshes.new("mecha flame")
        me.from_pydata(verts, [], faces)
        for p in me.polygons:
            p.use_smooth = True
        me.materials.append(None)
        return me

    def _flame(self, name, spec, colour):
        # (one shared mesh with an empty slot: each flame's material goes on its object)
        obj = self._link(bpy.data.objects.new(name, self._flame_mesh), shadow=False)
        obj.material_slots[0].link = "OBJECT"
        obj.material_slots[0].material = self._flame_material(name, colour)
        obj["bright"] = 0.0
        return obj, spec

    def _light(self, name, colour, radius):
        data = bpy.data.lights.new(name, "POINT")
        data.color = tuple(c / max(max(colour), 1e-6) for c in colour)
        data.shadow_soft_size = radius
        data.energy = 0.0
        obj = bpy.data.objects.new(name, data)
        return self._link(obj)

    def _film_light(self, name, size):
        """An area light that lights the mecha only (light linking), unseen by the camera."""
        data = bpy.data.lights.new(name, "AREA")
        data.shape = "DISK"
        data.size = size
        data.energy = 0.0
        obj = bpy.data.objects.new(name, data)
        self.scene.collection.objects.link(obj)
        obj.visible_camera = False
        obj.visible_volume_scatter = False  # (no halo in the air round the mecha)
        try:
            obj.light_linking.receiver_collection = self.collection
        except Exception as e:  # (no light linking: it lights the city round it too)
            self.log("mecha: no light linking (%s)" % e)
        return obj

    def _aim(self, obj, at):
        d = Vector(at) - obj.location
        if d.length > 1e-6:
            obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

    def _film_light_pose(self, f):
        """The key from fx.keyFrom in the camera's frame, the rim from behind the mecha and across from the key
        (tools/mecha-driver.js filmLight)."""
        cam = self.scene.camera
        if cam is None or not f["vis"]:
            self.key_light.data.energy = self.rim_light.data.energy = 0.0
            return
        mw = cam.matrix_world
        r, u, back = mw.col[0].xyz.normalized(), mw.col[1].xyz.normalized(), mw.col[2].xyz.normalized()
        fr = self.fx.get("keyFrom") or [-0.7, 0.6, -0.5]
        kd = (r * fr[0] + u * fr[1] - back * fr[2]).normalized()
        c = bv(f["centre"])
        for obj, colour, k, where, dist in (
            (self.key_light, self.fx.get("key") or [0.55, 0.5, 0.45], self.key_k, kd, 22.0),
            (self.rim_light, self.fx.get("rim") or [0.55, 0.75, 1.0], self.rim_k, (-back * 1.0 + u * 0.55 - r * fr[0] * 0.6).normalized(), 18.0),
        ):
            m = max(max(colour), 1e-6)
            obj.data.color = tuple(v / m for v in colour)
            obj.data.energy = k * m
            obj.location = c + where * dist
            self._aim(obj, c)

    def _ring(self):
        me = bpy.data.meshes.new("mecha flash ring")
        verts, faces, seg = [], [], 48
        for j in range(seg):
            a = 2 * math.pi * j / seg
            for r in (0.82, 1.0):
                verts.append((r * math.cos(a), 0.0, r * math.sin(a)))
        for j in range(seg):
            a, b = 2 * j, 2 * ((j + 1) % seg)
            faces.append((a, b, b + 1, a + 1))
        me.from_pydata(verts, [], faces)
        obj = self._link(bpy.data.objects.new("mecha flash ring", me), shadow=False)
        me.materials.append(self._emit_material("mecha flash", self.colour))
        obj["tint"] = (*self.colour, 1.0)
        obj["bright"] = 0.0
        return obj

    def _trail_object(self):
        me = bpy.data.meshes.new("mecha trails")
        obj = self._link(bpy.data.objects.new("mecha trails", me), shadow=False)
        m = bpy.data.materials.new("mecha trail")
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = node(nt, "ShaderNodeOutputMaterial", (600, 0))
        emit = node(nt, "ShaderNodeEmission")
        nt.links.new(attribute(nt, "col").outputs["Color"], emit.inputs["Color"])
        nt.links.new(math_node(nt, "MULTIPLY", attribute(nt, "k").outputs["Fac"], self.trail_k), emit.inputs["Strength"])
        add = node(nt, "ShaderNodeAddShader")
        nt.links.new(node(nt, "ShaderNodeBsdfTransparent").outputs[0], add.inputs[0])
        nt.links.new(emit.outputs[0], add.inputs[1])
        nt.links.new(add.outputs[0], out.inputs["Surface"])
        me.materials.append(m)
        obj.visible_shadow = False
        return obj

    # ------------------------------------------------------------------ motion
    def _flame_pose(self, spec, f):
        kind, k, lk, rad, bk = spec
        fl, br = f["flame"]
        s = f["scale"]
        src = f["nozzle" if kind == "nozzle" else "boot"][k]
        if kind == "nozzle":
            length = fl * lk
        else:
            length = (0.3 + 0.25 * f["fast"]) * s * min(1.0, fl * 2)
        on = f["vis"] and fl >= 0.05
        return frame_matrix(src[:3], src[3:], max(length, 1e-3), rad * s), (br * bk if on else 0.0), on

    def _key_matrix(self, obj, m, frame, last):
        loc, rot, sca = m.decompose()
        if last is not None and rot.dot(last) < 0:
            rot.negate()
        obj.location, obj.rotation_quaternion, obj.scale = loc, rot, sca
        obj.keyframe_insert("location", frame=frame)
        obj.keyframe_insert("rotation_quaternion", frame=frame)
        obj.keyframe_insert("scale", frame=frame)
        return rot

    def key(self, frames=None):
        """Key every part's and flame's transform on every frame (or the given ones), and visibility."""
        frames = range(len(self.frames)) if frames is None else frames
        last = [None] * (len(self.parts) + len(self.flames))
        for i in frames:
            f = self.frames[i]
            for p, obj in enumerate(self.parts):
                m = GAME_TO_BLENDER @ row_matrix(f["m"], p)
                if not f["vis"]:
                    m = m @ Matrix.Scale(1e-4, 4)
                last[p] = self._key_matrix(obj, m, i, last[p])
            for q, (obj, spec) in enumerate(self.flames):
                m, _, on = self._flame_pose(spec, f)
                if not on:
                    m = m @ Matrix.Scale(1e-4, 4)
                last[len(self.parts) + q] = self._key_matrix(obj, m, i, last[len(self.parts) + q])
            for obj in self.parts + [o for o, _ in self.flames]:
                obj.hide_render = not f["vis"]
                obj.keyframe_insert("hide_render", frame=i)
        for obj in self.parts + [o for o, _ in self.flames]:
            ad = obj.animation_data
            if ad and ad.action:
                for fc in _fcurves(ad.action):
                    for kp in fc.keyframe_points:
                        kp.interpolation = "CONSTANT" if fc.data_path == "hide_render" else "LINEAR"
        self.keyed = True
        self.log("mecha: %d parts and %d flames keyed over %d frames" % (len(self.parts), len(self.flames), len(frames)))

    def pose(self, i, cam=None):
        """Frame i: what is not keyed (lights, brightness, the trails). cam: the camera's position, game axes."""
        f = self.frames[i]
        if not self.keyed:
            self.key([i])
        night = self.night
        for obj, spec in self.flames:
            _, bright, _ = self._flame_pose(spec, f)
            obj["bright"] = bright
        vis = bool(f["vis"])
        fl, br = f["flame"]
        # the fire's light on its own back and legs, and the room round it
        self.spill.location = bv(f["spill"])
        self.spill.data.energy = self.light_k * br * (0.35 + 0.65 * night) if vis and fl > 0.05 else 0.0
        self.core_light.location = bv(f["core"])
        self.core_light.data.energy = self.light_k * 0.08 * (0.2 + night) if vis else 0.0
        self.eye_light.location = bv(f["eye"])
        self.eye_light.data.energy = self.light_k * 0.05 * (0.2 + night) if vis else 0.0
        # the unfolding flash: a ring growing out round the seat, and its light
        fx = f["flash"] if vis else 0.0
        seat = bv(f["seat"])
        self.ring.location = seat + Vector((0, 0, 0.5))
        size = 1.2 + 2.8 * (1 - fx)
        self.ring.scale = (size, size, size)
        view = bv(cam if cam is not None else f["centre"]) - self.ring.location
        self.ring.rotation_quaternion = Vector((0, 1, 0)).rotation_difference(view) if view.length > 1e-6 else Quaternion()  # (facing the camera)
        self.ring["bright"] = 30.0 * fx
        self.ring.hide_render = fx < 0.01
        self.flash_light.location = seat + Vector((0, 0, 0.5))
        self.flash_light.data.energy = self.light_k * 4.0 * fx
        self._film_light_pose(f)
        self._trails(i, cam if cam is not None else f["centre"])

    def _trails(self, i, cam):
        """The wing-tip trails (tools/mecha-driver.js filmTrails): each tip's path over the last trail_life
        seconds, from the bake's `tip` of this frame and the frames before, smoothed (Catmull-Rom), a ribbon
        across the run and the line of sight, widest and brightest at the tip, white there cooling to cyan."""
        me = self.trail.data
        me.clear_geometry()
        f = self.frames[i]
        fps = float(self.bake.get("fps", 60))
        back = max(2, int(round(self.trail_life * fps)) + 1)
        hist = [self.frames[j] for j in range(i, max(-1, i - back - 1), -1) if self.frames[j]["vis"]]
        if not f["vis"] or len(hist) < 3:
            self.trail.hide_render = True
            return
        eye = Vector(cam)
        verts, faces, ks, cols = [], [], [], []
        for t in (0, 1):
            P = [Vector(h["tip"][t]) for h in hist]
            if (P[0] - P[-1]).length < 0.3:  # (barely moving: no trail)
                continue
            # Catmull-Rom, 4 points a segment
            Q = []
            for a in range(len(P) - 1):
                p0, p1, p2, p3 = P[max(a - 1, 0)], P[a], P[a + 1], P[min(a + 2, len(P) - 1)]
                for s4 in range(4):
                    u = s4 / 4
                    Q.append(0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3))
            Q.append(P[-1])
            n = len(Q)
            base = len(verts)
            for q_i, q in enumerate(Q):
                k = 1 - q_i / (n - 1)  # 1 at the tip
                run = Q[max(q_i - 1, 0)] - Q[min(q_i + 1, n - 1)]
                w = run.cross(eye - q)
                w = w.normalized() if w.length_squared > 1e-10 else Vector((0, 1, 0))
                wd = self.trail_width * k * (0.35 + 0.65 * k)
                c = (0.45 + 0.55 * k, 0.85 + 0.15 * k, 1.0, 1.0)
                for sg in (-1, 1):
                    verts.append(bv(q + w * wd * sg))
                    ks.append(k * k)
                    cols.append(c)
            for a in range(n - 1):
                v = base + 2 * a
                faces.append((v, v + 1, v + 3, v + 2))
        if not faces:
            self.trail.hide_render = True
            return
        me.from_pydata([tuple(v) for v in verts], [], faces)
        me.attributes.new("k", "FLOAT", "POINT").data.foreach_set("value", np.asarray(ks, dtype=np.float64))
        me.attributes.new("col", "FLOAT_COLOR", "POINT").data.foreach_set("color", np.asarray(cols, dtype=np.float64).ravel())
        if not me.materials:
            me.materials.append(bpy.data.materials["mecha trail"])
        self.trail.hide_render = False


def _fcurves(action):
    """An action's F-curves: Blender 5 keeps them in layers, strips and channel bags."""
    if hasattr(action, "fcurves") and action.fcurves is not None:
        try:
            return list(action.fcurves)
        except Exception:
            pass
    out = []
    for layer in getattr(action, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                out.extend(bag.fcurves)
    return out
