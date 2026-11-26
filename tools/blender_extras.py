"""A drifting cumulus layer (with its shadows on the city) for the Cycles renders.

(Upstream also built Manhattan's surroundings here, the Hudson, New Jersey and the bridges; Tokyo's far city
comes from the export instead: the far_* meshes, src/far-city.js.)"""

import math
import time

import bpy
import numpy as np


_CLOUD_BASE = 1150.0
_CLOUD_DEPTH = 480.0
_CLOUD_TILE = 24_576.0
_CLOUD_RESOLUTION = 768
_CLOUD_SLICES = 24
_CLOUD_WIND = (9.0, 3.2, 0.0)  # east and north, in metres per second
_CLOUD_SHADOW = 0.37


def _cloud_noise(rng, resolution, layers, frequency):
    """Yield smoothly interpolated, tileable noise slices."""
    position = np.arange(resolution, dtype=np.float32) * (frequency / resolution)
    lo = position.astype(np.int32)
    hi = (lo + 1) % frequency
    t = (position - lo).astype(np.float32)
    t *= t * (3 - 2 * t)
    planes = rng.random((4, frequency, frequency), dtype=np.float32)
    for layer in range(layers):
        height = 3 * layer / (layers - 1)
        bottom = int(height)
        blend = height - bottom
        blend *= blend * (3 - 2 * blend)
        plane = planes[bottom] * (1 - blend) + planes[min(3, bottom + 1)] * blend
        row = plane[lo] * (1 - t[:, None]) + plane[hi] * t[:, None]
        yield row[:, lo] * (1 - t) + row[:, hi] * t


def _sample_periodic(field, x, y):
    """Sample a periodic 2D field at fractional pixel coordinates."""
    n = field.shape[0]
    ix, iy = np.floor(x).astype(np.int32), np.floor(y).astype(np.int32)
    fx, fy = (x - ix).astype(np.float32), (y - iy).astype(np.float32)
    x0, y0 = ix % n, iy % n
    x1, y1 = (ix + 1) % n, (iy + 1) % n
    a = field[y0, x0] * (1 - fx) + field[y0, x1] * fx
    b = field[y1, x0] * (1 - fx) + field[y1, x1] * fx
    return a * (1 - fy) + b * fy


def _cloud_images(coverage, seed, sun):
    """Build a tile of cumulus and pre-light it by tracing toward the sun."""
    rng = np.random.default_rng(seed)
    n, layers = _CLOUD_RESOLUTION, _CLOUD_SLICES
    cell = _CLOUD_TILE / n
    step = _CLOUD_DEPTH / layers
    heights = ((np.arange(layers, dtype=np.float32) + 0.5) * step)[:, None, None]
    density = np.zeros((layers, n, n), dtype=np.float32)
    # Jitter and skip sites, then grow overlapping rounded turrets. The lower
    # condensation level is shared. Heights and spacing vary within a cluster.
    sites = 11
    for j in range(sites):
        for i in range(sites):
            if rng.random() > min(1.0, coverage * 2.03):
                continue
            x, y = (np.array((i, j)) + rng.uniform(-0.17, 1.17, 2)) * n / sites
            size = rng.uniform(0.58, 1.38) * (0.64 + coverage * 0.9)
            stretch = rng.uniform(0.85, 1.52)
            axis = rng.uniform(0, math.tau)
            ca, sa = math.cos(axis), math.sin(axis)
            for _ in range(rng.integers(10, 23)):
                a, b = rng.normal(0, 0.56, 2)
                px = x + (a * ca * stretch - b * sa) * 710 * size / cell
                py = y + (a * sa * stretch + b * ca) * 710 * size / cell
                radius = rng.uniform(180, 510) * size
                top = rng.uniform(190, 510) * (1.0 - 0.28 * min(1.5, math.hypot(a, b)))
                xs = np.arange(math.floor(px - radius / cell), math.ceil(px + radius / cell) + 1)
                ys = np.arange(math.floor(py - radius / cell), math.ceil(py + radius / cell) + 1)
                planar = (((xs - px) * cell / radius) ** 2
                          + (((ys - py) * cell / radius) ** 2)[:, None]).astype(np.float32)
                r2 = planar + ((heights - top * 0.37) / (top * 0.66)) ** 2
                puff = np.maximum(0, 1 - r2) ** 0.85
                iy, ix = ys[:, None] % n, xs % n
                old = density[:, iy, ix]
                density[:, iy, ix] = np.maximum(old, puff) + 0.12 * np.minimum(old, puff)

    # Distort the envelopes before erosion so small lobes break up the big ones.
    xy = np.arange(n, dtype=np.float32)
    noise = [_cloud_noise(rng, n, layers, size) for size in (79, 79, 120, 256)]
    for layer, (dx, dy, coarse, fine) in enumerate(zip(*noise)):
        warped = _sample_periodic(density[layer], xy + (dx - 0.5) * 6.4,
                                  xy[:, None] + (dy - 0.5) * 6.4)
        density[layer] = warped - 0.49 * coarse - 0.21 * fine

    density = np.maximum(0, density - 0.06)
    density *= np.minimum(heights / 85, 1) * np.minimum((_CLOUD_DEPTH - heights) / 74, 1)
    # March along the slanted sunlight one layer at a time. Reuse the integral
    # from the next layer, and blur each fractional-cell shift bilinearly.
    offset = np.asarray(sun[:2]) * step / (cell * max(0.14, sun[2]))
    ix, iy = np.floor(offset).astype(int)
    fx, fy = offset - (ix, iy)

    def toward_sun(field):
        shift = np.roll(field, (-iy, -ix), axis=(0, 1))
        shift = shift * (1 - fx) + np.roll(shift, -1, axis=1) * fx
        return shift * (1 - fy) + np.roll(shift, -1, axis=0) * fy

    optical_depth = np.zeros((n, n), dtype=np.float32)
    pixel = np.ones((n, n, 4), dtype=np.float32)
    images = []
    for layer in reversed(range(layers)):
        optical_depth = toward_sun(optical_depth)
        voxel = density[layer] * (8.4 / layers)
        pixel[:, :, 0] = np.exp(-1.8 * voxel)
        pixel[:, :, 1] = np.exp(-(optical_depth + 0.48 * voxel) / max(0.24, sun[2]) * 0.71)
        if layer == 0:
            pixel[:, :, 2] = 1 - np.exp(-(optical_depth + voxel) * 1.2)
        # float: 24 layers of 8-bit transmittance multiplied together showed as contour bands in the clouds
        image = bpy.data.images.new(f"Cumulus transmittance and light {layer + 1}", n, n, alpha=False, float_buffer=True)
        image.colorspace_settings.name = "Non-Color"
        image.pixels.foreach_set(pixel.ravel())
        image.pack()
        images.append(image)
        optical_depth += voxel
    return images[::-1]


class _CloudShader:
    def __init__(self, tree):
        self.tree = tree

    def node(self, kind, *inputs):
        n = self.tree.nodes.new(kind)
        for i, value in enumerate(inputs):
            self.set(n.inputs[i], value)
        return n

    def set(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.tree.links.new(value, socket)
        else:
            socket.default_value = value

    def math(self, op, *inputs):
        node = self.node("ShaderNodeMath", *inputs)
        node.operation = op
        return node.outputs[0]

    def vector(self, op, a, b):
        node = self.node("ShaderNodeVectorMath", a)
        node.operation = op
        self.set(node.inputs[3 if op == "SCALE" else 1], b)
        return node.outputs["Vector"]

    def channels(self, image, uv):
        node = self.node("ShaderNodeTexImage")
        node.image = image
        self.set(node.inputs["Vector"], uv)
        return self.node("ShaderNodeSeparateColor", node.outputs["Color"]).outputs


def _cloud_coordinates(shader, control, position):
    drift = shader.node("ShaderNodeValue")
    drift.label = "Cumulus layer · drift_seconds"
    driver = drift.outputs[0].driver_add("default_value").driver
    driver.type = "AVERAGE"
    seconds = driver.variables.new()
    seconds.type = "SINGLE_PROP"
    seconds.targets[0].id = control
    seconds.targets[0].data_path = '["drift_seconds"]'
    motion = shader.vector("SCALE", _CLOUD_WIND, drift.outputs[0])
    return shader.vector("SCALE", shader.vector("SUBTRACT", position, motion), 1 / _CLOUD_TILE)


def _cloud_material(images, elevation, control, world):
    mat = bpy.data.materials.new("Cumulus | drift")
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    mat.cycles.emission_sampling = "NONE"
    mat.node_tree.nodes.clear()
    s = _CloudShader(mat.node_tree)
    m, vec = s.math, s.vector
    geometry = s.node("ShaderNodeNewGeometry").outputs
    travel = geometry["Incoming"]
    # Incoming points back toward the ray origin. Position is the intersection
    # at cloud base. Follow the ray upward for the virtual layer intersections.
    inc_z = s.node("ShaderNodeSeparateXYZ", travel).outputs["Z"]
    altitude = m("MULTIPLY", inc_z, -1.0)
    divisor = m("MAXIMUM", altitude, 0.205)
    slope = vec("SCALE", travel, m("DIVIDE", -1.0 / _CLOUD_TILE, divisor))
    uv = _cloud_coordinates(s, control, geometry["Position"])
    # The baked tile has one cell every 32 m: its puffs come out as smooth domes. Push the lookup about with
    # noise at two sizes so their outlines billow and break up.
    for size, push in ((1 / 1700.0, 1300.0), (1 / 520.0, 420.0)):
        lumps = s.node("ShaderNodeTexNoise")
        lumps.inputs["Scale"].default_value = size * _CLOUD_TILE
        lumps.inputs["Detail"].default_value = 5.0
        s.set(lumps.inputs["Vector"], uv)
        uv = vec("ADD", uv, vec("SCALE", vec("SUBTRACT", lumps.outputs["Color"], (0.5, 0.5, 0.5)), push / _CLOUD_TILE))
    airmass = m("DIVIDE", 1.0, m("MAXIMUM", altitude, 0.28))

    remaining, lighting = 1.0, 0.0
    for i, image in enumerate(images):
        height = _CLOUD_DEPTH * (i + 0.5) / len(images)
        at = vec("ADD", uv, vec("SCALE", slope, height))
        channels = s.channels(image, at)
        transmittance = m("POWER", channels["Red"], airmass)
        weight = m("MULTIPLY", remaining, m("SUBTRACT", 1, transmittance))
        lighting = m("MULTIPLY_ADD", weight, channels["Green"], lighting)
        remaining = m("MULTIPLY", remaining, transmittance)
    alpha = m("SUBTRACT", 1, remaining)
    sunlight = m("DIVIDE", lighting, m("MAXIMUM", alpha, 0.0001))
    firm = s.node("ShaderNodeMapRange")  # a cloud's edge is a short step, not a long fade
    firm.interpolation_type = "SMOOTHSTEP"
    for label, value in (("Value", alpha), ("From Min", 0.1), ("From Max", 0.6)):
        s.set(firm.inputs[label], value)
    alpha = firm.outputs["Result"]

    # Fade the distant cloud deck into the atmospheric horizon. Above the
    # fade the changing ray spacing gives genuine angular compression.
    horizon = s.node("ShaderNodeMapRange")
    horizon.interpolation_type = "SMOOTHERSTEP"
    for label, value in (("Value", altitude), ("From Min", 0.048), ("From Max", 0.187)):
        s.set(horizon.inputs[label], value)
    alpha = m("MULTIPLY", alpha, horizon.outputs["Result"])

    low = max(0.0, min(1.0, (35 - elevation) / 29))
    ambient = s.node("ShaderNodeRGB")
    ambient.outputs[0].default_value = (3.39 + 0.44 * low, 3.69 - 0.20 * low, 4.05 - 0.84 * low, 1)
    direct = (9.5 + low * 2.9, 9.6 - low * 1.2, 9.1 - low * 3.9)
    colour = vec("ADD", ambient.outputs[0], vec("SCALE", direct, sunlight))
    emission = s.node("ShaderNodeEmission")
    s.set(emission.inputs["Color"], colour)

    background = next((n for n in world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if background is not None:
        emission.inputs["Strength"].default_value = background.inputs["Strength"].default_value
    clear = s.node("ShaderNodeBsdfTransparent").outputs[0]
    clouds = s.node("ShaderNodeMixShader", alpha, clear, emission.outputs[0])
    s.node("ShaderNodeOutputMaterial", clouds.outputs[0])
    return mat


def _shadow_material(image, sun, control):
    mat = bpy.data.materials.new("Cumulus · sun transmission")
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    mat.node_tree.nodes.clear()
    s = _CloudShader(mat.node_tree)
    geometry = s.node("ShaderNodeNewGeometry").outputs
    uv = _cloud_coordinates(s, control, geometry["Position"])
    # Apply the pre-integrated transmittance near the sun. The rest of the
    # Nishita hemisphere remains available for skylight.
    dot = s.node("ShaderNodeVectorMath", geometry["Incoming"], tuple(-x for x in sun))
    dot.operation = "DOT_PRODUCT"
    direct = s.math("GREATER_THAN", dot.outputs["Value"], 0.9994)
    amount = s.math("MULTIPLY", s.channels(image, uv)["Blue"], direct)
    shadow = s.node("ShaderNodeBsdfTransparent")
    s.set(shadow.inputs["Color"], s.math("MULTIPLY_ADD", amount, -_CLOUD_SHADOW, 1.0))
    s.node("ShaderNodeOutputMaterial", shadow.outputs[0])
    return mat


def _cloud_plane(scene, name, altitude):
    radius = 34_000
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([(-radius, -radius, altitude), (radius, -radius, altitude),
                      (radius, radius, altitude), (-radius, radius, altitude)],
                     [], [(0, 1, 2, 3)])
    obj = bpy.data.objects.new(name, mesh)
    obj.visible_diffuse = False
    obj.visible_transmission = False
    obj.visible_volume_scatter = False
    scene.collection.objects.link(obj)
    return obj


def add_clouds(scene, world, sun_bearing_deg, sun_elevation_deg, coverage=0.4, seed=3):
    """Put clouds above the Nishita world; keyframe Cumulus layer["drift_seconds"]."""
    coverage = min(1.0, max(0.0, coverage))
    if coverage == 0:
        return
    started = time.monotonic()
    bearing, elevation = map(math.radians, (sun_bearing_deg, sun_elevation_deg))
    sun = (math.sin(bearing) * math.cos(elevation),
           math.cos(bearing) * math.cos(elevation), math.sin(elevation))
    images = _cloud_images(coverage, seed, sun)
    layer = _cloud_plane(scene, "Cumulus layer", _CLOUD_BASE)
    layer["drift_seconds"] = 0.0
    layer.id_properties_ui("drift_seconds").update(
        description="Cloud travel in seconds at the wind speed set in blender_extras.py",
        soft_min=0, soft_max=120,
    )
    layer.visible_shadow = False
    layer.data.materials.append(_cloud_material(images, sun_elevation_deg, layer, world))
    if _CLOUD_SHADOW > 0 and sun[2] > 0:
        shadow = _cloud_plane(scene, "Cumulus shadow", _CLOUD_BASE + _CLOUD_DEPTH / _CLOUD_SLICES / 2)
        shadow.visible_camera = False
        shadow.visible_glossy = False
        shadow.data.materials.append(_shadow_material(images[0], sun, layer))
    print(f"[extras] clouds baked in {time.monotonic() - started:.2f}s", flush=True)
