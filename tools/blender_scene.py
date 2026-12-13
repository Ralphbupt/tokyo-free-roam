# Builds the Tokyo scene (one district plus the far city) in Blender from the game's export and renders
# it with Cycles. Runs on Blender 5.2 (and is kept working on 4.5 where that costs nothing: see compat below).
#
#   blender -b --python blender_scene.py -- --root <folder with city.glb, scene.json, models/> \
#       --camera '{"pos":[x,y,z],"yaw":deg,"pitch":deg,"fov":deg}' --out frame.png
#
# or a whole shot, one image per frame, from a file written by tools/bake-shots.mjs (the camera move plus
# where every car and passer-by is, frame by frame):
#
#   blender -b --python blender_scene.py -- --root <folder> --shot shots/01-name.json --out-dir frames/01
#       [--frames first:end:step] [--shutter 0.5]
#
# Rendering a shot can be stopped and started again: frames already on disk are skipped.
#
# The export (tools/export-blender.mjs) carries geometry plus per-vertex numbers; the materials are
# rebuilt here as node trees. Everything in scene.json and on the command line is in the game's axes
# (+x east, +y up, +z south); GAME_TO_BLENDER turns that into Blender's (+x east, +y north, +z up).

import argparse
import json
import math
import os
import re
import sys
import time

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blender_facade
import blender_street

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--root", required=True)
ap.add_argument("--out", default="frame.png")
ap.add_argument("--camera", default=None, help="JSON: pos [x,y,z] in game axes, yaw and pitch in degrees, fov (vertical) in degrees")
ap.add_argument("--view", default=None, help="a views file as tools/still.mjs takes ([{name, pos, yaw, pitch, fov, night}]): render the view named by --view-name from the same camera as the browser still")
ap.add_argument("--view-name", default=None)
ap.add_argument("--width", type=int, default=2560)
ap.add_argument("--height", type=int, default=1440)
ap.add_argument("--samples", type=int, default=160)
ap.add_argument("--night", type=float, default=0.0, help="0 = day, 1 = night (windows lit, sun off)")
ap.add_argument("--exposure", type=float, default=0.0, help="stops added on top of the automatic exposure")
ap.add_argument("--sun-bearing", type=float, default=None, help="compass bearing of the sun, degrees clockwise from north (default: the game's sun, scene.json)")
ap.add_argument("--sun-elevation", type=float, default=None, help="degrees above the horizon (default: the game's sun)")
ap.add_argument("--sun-relative", type=float, default=140.0, help="day/dusk: put the sun this many degrees clockwise from where the camera looks (its middle frame), so every shot is lit from the side and a little behind, as a film crew would pick the hour; empty string/--sun-relative 999 = off (the preset's compass bearing)")
ap.add_argument("--sun", default="afternoon", choices=("afternoon", "morning", "noon", "dusk", "game"), help="day: where the sun stands unless --sun-bearing/--sun-elevation say: afternoon = low from the south-west (late autumn, about 15:00: long raking shadows), morning = low from the east-south-east, noon = the game's high sun, game = scene.json")
ap.add_argument("--haze", type=float, default=0.00012, help="distance haze density per metre, as the game's uFogDensity: 1 - exp(-(d * haze)^2) of the view is air (0 = none)")
ap.add_argument("--sky-dust", type=float, default=0.03, help="dust in the air: more makes a paler, hazier sky")
ap.add_argument("--sky-ozone", type=float, default=1.5, help="ozone: more makes the sky a deeper blue, most of all with a low sun")
ap.add_argument("--time", type=float, default=0.0, help="for a still: the moment, in seconds, that moving things (screens) are shown at")
ap.add_argument("--wet", type=float, default=0.0, help="rain-wet streets, 0..1 (default: dry)")
ap.add_argument("--no-trees", action="store_true")
ap.add_argument("--dry-run", action="store_true", help="build the scene and pose a few of the shot's frames, but render nothing (needs no graphics card)")
ap.add_argument("--no-extras", action="store_true", help="skip the clouds")
ap.add_argument("--no-far", action="store_true", help="leave out the far city (the far_* meshes and far street lights), even if the export has it")
ap.add_argument("--far-lamp-glow", type=float, default=60.0, help="night: brightness of a far street light (seen only, it lights nothing)")
ap.add_argument("--save-blend", default=None)
ap.add_argument("--shot", default=None, help="a shot baked by tools/bake-shots.mjs: render its frames instead of one still")
ap.add_argument("--out-dir", default=None, help="where a shot's frames go (00000.png, 00001.png, ...)")
ap.add_argument("--frames", default=None, help="first:end:step of the shot's frames to render, like a Python slice")
ap.add_argument("--overwrite", action="store_true", help="render frames again even if their image exists")
ap.add_argument("--filter-width", type=float, default=1.0, help="pixel filter width in pixels: Cycles' own 1.5 is soft, about 1.0 is crisp")
ap.add_argument("--ground-detail", type=int, default=1, help="1: asphalt grain and cracks, pavement flags, mottled grass; 0: the flat colours of before")
ap.add_argument("--shutter", type=float, default=0.0, help="motion blur from the camera's own movement: shutter time in frames (0.5 = 180 degrees), 0 = off")
ap.add_argument("--no-people", action="store_true")
ap.add_argument("--denoiser", default="auto", choices=("auto", "optix", "oidn", "off"), help="auto: OptiX's on an RTX card, else Open Image Denoise")
ap.add_argument("--device", default="auto", choices=("auto", "cpu"), help="cpu: leave the graphics card alone (slow: for small test stills)")
ap.add_argument("--threads", type=int, default=0, help="with --device cpu: how many processor threads to use (0 = all)")
ap.add_argument("--noise", type=float, default=0.02, help="adaptive sampling's noise threshold: lower spends more samples where the picture is still grainy")
ap.add_argument("--game-models", action="store_true", help="use the game's lightened car, tree and landmark models rather than the originals")
ap.add_argument("--landmark-maps", type=int, default=1, help="a landmark drawn from its original: 1 keeps its own roughness, metal and relief maps, 0 uses its colour only")
ap.add_argument("--night-sky", type=float, default=2.6, help="night: strength of the glow the sky gives back, which fills every unlit road and wall (0.6: the dark streets of the first probes)")
ap.add_argument("--lamp-glow", type=float, default=520.0, help="night: brightness of a street lamp, and with it of its pool on the pavement and its halo (300: the first probes)")
ap.add_argument("--transform", default="AgX", help="the view transform: AgX (soft, desaturates bright colour), or 'Khronos PBR Neutral' (keeps the fireworks' and the tower's hue)")
ap.add_argument("--look", default="AgX - High Contrast", help="the view transform's look, e.g. 'AgX - Base Contrast' for softer shadows")
# ---- the day look (round 2, 2026-11-27): every number here has its reasoning where it is used
lk = ap.add_argument_group("day look")
lk.add_argument("--wall-albedo-max", type=float, default=0.6, help="walls and roofs: brightness (linear albedo) they roll off towards; 0 = the game's colours as they are")
lk.add_argument("--wall-albedo-knee", type=float, default=0.4, help="walls darker than this keep the game's colour exactly")
lk.add_argument("--meter", default="incident", choices=("incident", "scene"), help="day exposure: incident = from the light itself (a grey card under this sun and sky; the same for every shot), scene = from the picture (the old meter)")
lk.add_argument("--day-key", type=float, default=0.18, help="incident meter: what an 18%% grey card lying flat in the open comes out at (0.18 = 'sunny 16')")
lk.add_argument("--ev", type=float, default=None, help="fix the exposure (stops) outright, overriding the meter (use the value a still logged, to match shots)")
lk.add_argument("--glass-tilt", type=float, default=0.012, help="day: how far a pane of glass leans (smoothly across a wall); the night keeps the old 0.05 per pane")
lk.add_argument("--glass-variation", type=float, default=0.25, help="day: how much a glass wall's reflectance drifts across it")
lk.add_argument("--leaf-gain", type=float, default=4.5, help="leaves: brightness multiplier on the models' (very dark) leaf textures")
lk.add_argument("--leaf-tint-gamma", type=float, default=0.5, help="leaves: the game's per-tree tint is applied as tint^this (1 = as the game; 0.5 = half as strong, in stops)")
lk.add_argument("--leaf-floor", type=float, default=0.06, help="leaves: darkest leaf texels are lifted to about this (linear luminance)")
lk.add_argument("--leaf-translucency", type=float, default=0.2, help="leaves: share of light passed through the leaf (backlit crowns glow); 0 = off")
lk.add_argument("--leaf-saturation", type=float, default=1.15, help="leaves: saturation of the leaf colour")
lk.add_argument("--haze-blue", type=float, default=0.6, help="day: how much thin (mid-distance) haze leans to blue rather than the white of the horizon")
lk.add_argument("--sun-glare", type=float, default=None, help="the sun's glare around its disc, for the camera: x this (default 1 by day, 0.3 at dusk, where the sun can stand in the frame)")
lk.add_argument("--sun-intensity", type=float, default=1.35, help="day: the physical sky's sun x this (its sky light stays): harder sunlight against the shade, so walls in sun and in shadow part more (1 = the 2026-11-27 film)")
lk.add_argument("--wall-tint", type=float, default=0.65, help="share of buildings whose wall colour is pulled towards one of Tokyo's wall colours (tile, concrete, render); 0 = the game's colours only (the 2026-11-27 film)")
lk.add_argument("--wall-tint-jitter", type=float, default=0.16, help="every building's wall brightness x 1 +- this")
lk.add_argument("--show-join", type=float, default=0.45, help="light show: share of towers that join it (and of their windows only some); 1 = every wall glows (the 2026-11-27 film)")
lk.add_argument("--show-join-boost", type=float, default=1.6, help="light show: how much brighter the towers that join shine (with --show-join < 1)")
lk.add_argument("--dusk-ev", type=float, default=-1.3, help="dusk shots (0 < night < 1): stops below what the incident meter says")
lk.add_argument("--grass-tone", type=float, default=0.85, help="lawns: brightness multiplier (saturation is taken down a fifth as well)")
lk.add_argument("--smooth-trees", type=int, default=0, help="1: smooth-shade the (low-poly) tree models; 0: as imported")
lk.add_argument("--clouds", default="dome", choices=("off", "dome", "slices"), help="day clouds: dome (default) = a soft procedural layer of fair-weather cumulus in the sky itself (no shadows, no steps); off; slices = the old 24-slice layer with shadows (posterises)")
lk.add_argument("--cloud-cover", type=float, default=0.3, help="dome clouds: share of the sky covered")
lk.add_argument("--sky", default="night", choices=("night", "dusk"), help="night sky: night = near-black blue with stars and the city's glow at the horizon; dusk = the old blue-hour gradient")
lk.add_argument("--night-zenith", type=float, default=1.0, help="night sky: brightness of the near-black blue overhead (x; the game's is about 5)")
lk.add_argument("--stars", type=float, default=0.6, help="night sky: brightness of the stars (0 = none)")
lk.add_argument("--format", default="png16", choices=("png16", "png8", "exr"), help="frames: png16 (default), png8 (Blender dithers it: no banding in 8 bits), exr (half float)")
lk.add_argument("--sign-glow", type=float, default=2.0, help="night: a sign's light = its picture x its glow x this")
lk.add_argument("--screen-glow", type=float, default=2.2, help="night: brightness of the big screens")
lk.add_argument("--screen-day", type=float, default=0.75, help="day: brightness of the big screens after exposure (1 = a white card in full sun)")
lk.add_argument("--saturation", type=float, default=1.08, help="day: final saturation (compositor)")
lk.add_argument("--bloom", type=float, default=0.25, help="day: glare on the brightest highlights only (sun glints on glass and cars); 0 = off")
lk.add_argument("--dof", type=float, default=0.0, help="depth of field: f-stop (e.g. 2.8 for a close shot); 0 = all sharp")
lk.add_argument("--focus", type=float, default=None, help="with --dof: focus distance in metres (default: what the centre of the view hits)")
st = ap.add_argument_group("street level (src/street-*.js, src/trains.js)")
st.add_argument("--street", type=int, default=1, help="0: leave out the street_* meshes (furniture, pavements, lots, paint)")
st.add_argument("--street-glow", type=float, default=1.5, help="night: street furniture's own light (lamp heads, signal lenses, vending machines) x this")
st.add_argument("--street-light-glow", type=float, default=150.0, help="night: the small extra lights of scene.json street.lights (vending machines, bus shelters, pole lamps); 0 = none")
st.add_argument("--station-glow", type=float, default=3.0, help="night: Tokyo Station's floodlights and lit windows (its per-vertex glow) x this")
st.add_argument("--firework-streak", type=float, default=1.0 / 30.0, help="fireworks: seconds of motion each star is drawn along (a shutter); 0 = round dots")
st.add_argument("--tower-glow", type=float, default=4.0, help="night: Tokyo Tower / Skytree floodlight, times the per-vertex glow (towers.js values are ~0.3-1)")
st.add_argument("--tower-peak", type=float, default=0.0, help="night: roll the towers' light off towards this (per channel, after --tower-glow), so the deck glass and the white bands keep their shape instead of burning to flat white; 0 = no roll-off")
st.add_argument("--firework-peak", type=float, default=1.5, help="fireworks: a star's colour x brightness is rolled off towards this (the bake goes to 8)")
st.add_argument("--firework-glow", type=float, default=5.0, help="fireworks: brightness of a star for the camera (x its baked colour x brightness)")
st.add_argument("--firework-size", type=float, default=1.0, help="fireworks: x the baked radius of each star")
st.add_argument("--firework-light", type=float, default=1.0, help="fireworks: strength of the up-to-8 real lights the bursts throw on the city; 0 = none")
st.add_argument("--trains", type=int, default=1, help="0: no trains even if the shot has them")
st.add_argument("--train-window-glow", type=float, default=1.8, help="night: brightness of the trains' lit windows")
st.add_argument("--sun-file", default=None, help="per-shot sun: a JSON {\"<area>/<shot>\": {\"bearing\": deg, \"elevation\": deg}} (default: tools/render/sun.json beside this script)")
st.add_argument("--film", default=None, help="the cut (film.json): a clip's \"sun\": {bearing, elevation} sets this shot's sun (default: <root>/../film.json if there)")
mc = ap.add_argument_group("the mecha film (tools/blender_mecha.py; nothing changes without --mecha)")
mc.add_argument("--mecha", default=None, help="a mecha bake (export/<area>/mecha/NN-<shot>.json, from node tools/mecha-film.mjs bake): put the player's mecha in, frame by frame with --shot (the same shot, baked at the same fps)")
mc.add_argument("--mecha-frame", type=int, default=0, help="for a still (no --shot): which of the bake's frames the mecha is posed at")
mc.add_argument("--mecha-glow", type=float, default=6.0, help="the visor's, core's and accents' light (x the mesh's glow)")
mc.add_argument("--mecha-flame", type=float, default=12.0, help="brightness of the thrusters' fire for the camera")
mc.add_argument("--mecha-light", type=float, default=250.0, help="watts of the fire's real light on the mecha and round it (the core and eyes get a little of it)")
mc.add_argument("--mecha-trail", type=float, default=10.0, help="brightness of the wing-tip trails")
mc.add_argument("--mecha-key", type=float, default=600.0, help="the film key light on the mecha (watts, x the bake's fx.key); 0 = none")
mc.add_argument("--mecha-rim", type=float, default=900.0, help="the film rim light on the mecha (watts, x the bake's fx.rim); 0 = none")
mc.add_argument("--mecha-trail-life", type=float, default=0.12, help="seconds of wing-tip path the trails show (the film's, tools/mecha-driver.js)")
mc.add_argument("--mecha-trail-width", type=float, default=0.045, help="half-width of a trail at the wing tip, metres")
mc.add_argument("--mecha-paint-gamma", type=float, default=2.2, help="the armour's paint: the game's colour fractions to the power of this (2.2: sRGB; lower lifts the dark navy plates towards how the game shows them)")
mc.add_argument("--mecha-wear", type=float, default=1.0, help="paint worn off the armour's edges (0 = none)")
lk.add_argument("--timing", default=None, help="append one JSON line per rendered frame (build seconds, render seconds) to this file")
args = ap.parse_args(argv)
blender_facade.WALL_MAX, blender_facade.WALL_KNEE = args.wall_albedo_max, args.wall_albedo_knee
blender_facade.GLASS_TILT, blender_facade.GLASS_VARIATION = args.glass_tilt, args.glass_variation
blender_facade.WALL_TINT_SHARE, blender_facade.WALL_TINT_JITTER = args.wall_tint, args.wall_tint_jitter
blender_facade.SHOW_JOIN, blender_facade.SHOW_JOIN_BOOST = args.show_join, args.show_join_boost
if args.no_extras:
    args.clouds = "off"
EXT = {"png16": ".png", "png8": ".png", "exr": ".exr"}[args.format]

if args.view:
    _views = json.load(open(args.view))
    _v = next((v for v in _views if v["name"] == args.view_name), None) if args.view_name else _views[0]
    if _v is None:
        sys.exit("no view named %r in %s (there are: %s)" % (args.view_name, args.view, ", ".join(v["name"] for v in _views)))
    args.camera = json.dumps({k: _v[k] for k in ("pos", "yaw", "pitch", "fov") if k in _v})
    if _v.get("night") and args.night == 0:
        args.night = 1.0
SHOT = json.load(open(args.shot)) if args.shot else None
if SHOT and SHOT.get("night") and args.night == 0:
    args.night = min(1.0, float(SHOT["night"]))  # (fractional: dusk, e.g. 0.4 on the Sumida shot)


T0 = time.time()
log = lambda *a: print("[scene %6.1fs]" % (time.time() - T0), *a, flush=True)
import atexit, shutil, tempfile
PROBE_DIR = tempfile.mkdtemp(prefix="scene-probe-")  # (own folder: two renders side by side must not share probe files)
atexit.register(shutil.rmtree, PROBE_DIR, True)
EV = 0.0          # the exposure in stops, once set (expose())
WHITE = 1.0       # day: what a white card lying in the open measures under this sun and sky (measure_incident())
SCREEN_DAY = []   # emission strength sockets of the big screens by day, set after the exposure
GAME_TO_BLENDER = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))

# ------------------------------------------------------------------ Blender version differences
# Written against 5.2; 4.5 differs in: use_nodes (needed there, deprecated in 5.x), the physical sky's name
# (NISHITA, dust_density -> MULTIPLE_SCATTERING, aerosol_density), the compositor (scene.node_tree with a
# Composite node -> a node group in scene.compositing_node_group with a Group Output), Glare's type (a
# property -> an input socket) and the names of the AgX looks.
BL5 = bpy.app.version >= (5, 0, 0)


def use_nodes(idblock):
    """Material/World node trees: always there in 5.x, switched on by hand before."""
    if not BL5:
        idblock.use_nodes = True
    return idblock.node_tree


def physical_sky(node, sun_disc):
    """Blender's physical sky (Nishita in 4.x, Multiple Scattering in 5.x)."""
    types = [e.identifier for e in node.bl_rna.properties["sky_type"].enum_items]
    node.sky_type = "MULTIPLE_SCATTERING" if "MULTIPLE_SCATTERING" in types else "NISHITA"
    node.sun_disc = sun_disc
    node.air_density, node.ozone_density = 1.0, args.sky_ozone
    if hasattr(node, "aerosol_density"):
        node.aerosol_density = args.sky_dust
    else:
        node.dust_density = args.sky_dust


def set_modifier_input(mod, group, name, value):
    """A geometry-nodes modifier's input, by the socket's name (4.x: an ID property on the modifier;
    5.x: mod.properties.inputs.<identifier>.value)."""
    key = next(s for s in group.interface.items_tree if s.name == name).identifier
    if BL5 and hasattr(mod, "properties"):
        getattr(mod.properties.inputs, key).value = value
    else:
        mod[key] = value


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
scene = bpy.context.scene
data = json.load(open(os.path.join(args.root, "scene.json")))
# the ground is a stack of thin layers; what the game puts at height 0 stands on its own layer here
ROAD_LEVEL, FOOT_LEVEL = data.get("levels", {}).get("roads", 0.0), data.get("levels", {}).get("foot", 0.0)
blender_street.ARGS, blender_street.ROOT, blender_street.DATA, blender_street.LOG = args, args.root, data, lambda *a: print("[street]", *a, flush=True)
# which side traffic keeps to: -1 left (Japan), +1 right. Set in src/handedness.js and written to scene.json
# by export-blender.mjs; an older scene.json without it is taken to be Tokyo's too.
DRIVE_SIDE = data.get("driveSide", -1)
# the sun where the game has it (scene.json "sun": the direction towards it, game axes), unless given
_sx, _sy, _sz = data.get("sun", [-0.38, 0.7, 0.6])
SUN_PRESETS = {"afternoon": (232.0, 28.0), "morning": (118.0, 24.0), "noon": (190.0, 45.0)}
if 0.0 < args.night < 1.0 and args.sun == "afternoon":
    args.sun = "dusk"  # a dusk shot: the sun on the horizon, low in the south-west (late autumn sunset)
SUN_PRESETS["dusk"] = (243.0, 4.0 - 7.0 * args.night)  # 0.4: 1.2 deg (last sun), 0.55: 0.2, 0.68: -0.8 (after sunset)
def camera_bearing():
    """Compass bearing the camera looks in: the still's yaw, or the shot's middle frame."""
    if args.camera:
        return float(json.loads(args.camera).get("yaw", 0.0))
    if SHOT and SHOT.get("frame"):
        x, y, z, w = SHOT["frame"][len(SHOT["frame"]) // 2]["cam"]["quat"]
        f = Quaternion((w, x, y, z)) @ Vector((0.0, 0.0, -1.0))  # game axes: -z is north, +x east
        return math.degrees(math.atan2(f.x, -f.z))
    return None


def shot_sun():
    """This shot's own sun, if anyone has chosen one: the baked shot's "sun", else its clip's "sun" in the
    film's cut (film.json), else tools/render/sun.json under "<area>/<shot>". {bearing, elevation}, either may
    be missing. So that neighbouring shots of one district agree on where the shadows fall."""
    if not SHOT:
        return None, None
    key = "%s/%s" % (SHOT.get("area", ""), SHOT.get("name", ""))
    if isinstance(SHOT.get("sun"), dict):
        return SHOT["sun"], "the shot"
    film = args.film or os.path.join(args.root, "..", "film.json")
    try:
        for clip in json.load(open(film)).get("clips", []):
            if clip.get("area") == SHOT.get("area") and clip.get("shot") == SHOT.get("name") and isinstance(clip.get("sun"), dict):
                return clip["sun"], film
    except (OSError, ValueError):
        pass
    table = args.sun_file or os.path.join(os.path.dirname(os.path.abspath(__file__)), "render", "sun.json")
    try:
        found = json.load(open(table)).get(key)
        if isinstance(found, dict):
            return found, table
    except (OSError, ValueError):
        pass
    return None, None


_chosen, _where = shot_sun()
if _chosen:
    if args.sun_bearing is None and _chosen.get("bearing") is not None:
        args.sun_bearing = float(_chosen["bearing"]) % 360.0
    if args.sun_elevation is None and _chosen.get("elevation") is not None:
        args.sun_elevation = float(_chosen["elevation"])
    # "args": per-shot values for any argument still at its default (e.g. a darker night shot's exposure)
    for key, value in (_chosen.get("args") or {}).items():
        key = key.replace("-", "_")
        if hasattr(args, key) and getattr(args, key) == ap.get_default(key):
            setattr(args, key, type(getattr(args, key))(value) if getattr(args, key) is not None else value)
    if _chosen.get("dusk_ev") is not None and args.dusk_ev == -1.3:  # (only if not given on the command line)
        args.dusk_ev = float(_chosen["dusk_ev"])
    log("sun for this shot from %s: %s" % (_where, json.dumps(_chosen)))
if args.sun in SUN_PRESETS:
    looking = camera_bearing() if abs(args.sun_relative) < 360 else None
    if args.sun_bearing is None and looking is not None:
        args.sun_bearing = (looking + args.sun_relative) % 360.0
        log("sun placed %+.0f degrees from the camera's heading %.0f: bearing %.0f" % (args.sun_relative, looking, args.sun_bearing))
    if args.sun_bearing is None:
        args.sun_bearing = SUN_PRESETS[args.sun][0]
    if args.sun_elevation is None:
        args.sun_elevation = SUN_PRESETS[args.sun][1]
if args.sun_bearing is None:
    args.sun_bearing = math.degrees(math.atan2(_sx, -_sz)) % 360.0
if args.sun_elevation is None:
    args.sun_elevation = math.degrees(math.asin(_sy / math.sqrt(_sx * _sx + _sy * _sy + _sz * _sz)))

# ------------------------------------------------------------------ node helpers
def new_material(name):
    mat = bpy.data.materials.new(name)
    nt = use_nodes(mat)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat, nt, bsdf


def math_node(nt, op, a, b=None, c=None):
    """A Math node; a, b, c are sockets or numbers. Returns its output socket."""
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    for i, v in enumerate((a, b, c)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            n.inputs[i].default_value = v
        else:
            nt.links.new(v, n.inputs[i])
    return n.outputs[0]


def mix_float(nt, fac, a, b):
    """a where fac is 0, b where it is 1."""
    n = nt.nodes.new("ShaderNodeMix")
    n.data_type = "FLOAT"
    for sock, v in ((n.inputs[0], fac), (n.inputs[2], a), (n.inputs[3], b)):
        if isinstance(v, (int, float)):
            sock.default_value = v
        else:
            nt.links.new(v, sock)
    return n.outputs[0]


def mix_colour(nt, fac, a, b, blend="MIX"):
    n = nt.nodes.new("ShaderNodeMix")
    n.data_type = "RGBA"
    n.blend_type = blend
    for sock, v in ((n.inputs[0], fac), (n.inputs[6], a), (n.inputs[7], b)):
        if isinstance(v, (int, float)):
            sock.default_value = v
        elif isinstance(v, (tuple, list)):
            sock.default_value = (*v, 1.0)
        else:
            nt.links.new(v, sock)
    return n.outputs[2]


def uv_pair(nt, name):
    """(u, v) of a UV map as the game wrote them (the importer stores v flipped)."""
    uv = nt.nodes.new("ShaderNodeUVMap")
    uv.uv_map = name
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(uv.outputs["UV"], sep.inputs[0])
    return sep.outputs["X"], math_node(nt, "SUBTRACT", 1.0, sep.outputs["Y"])


def vertex_colour(nt, obj):
    n = nt.nodes.new("ShaderNodeVertexColor")
    n.layer_name = obj.data.color_attributes[0].name if obj.data.color_attributes else ""
    return n.outputs["Color"]


def white_noise(nt, x, y):
    comb = nt.nodes.new("ShaderNodeCombineXYZ")
    for sock, v in ((comb.inputs[0], x), (comb.inputs[1], y)):
        if isinstance(v, (int, float)):
            sock.default_value = v
        else:
            nt.links.new(v, sock)
    n = nt.nodes.new("ShaderNodeTexWhiteNoise")
    n.noise_dimensions = "2D"
    nt.links.new(comb.outputs[0], n.inputs["Vector"])
    return n.outputs["Value"]


# ------------------------------------------------------------------ materials
def wet_surface(nt, bsdf, base, dry_roughness, wet, pools=1.0):
    """Ground after rain: darker and glossy, with standing water in its hollows, so that lamps, headlights
    and shop windows lie on it as streaks of light. base: the dry colour (a socket)."""
    geo = nt.nodes.new("ShaderNodeNewGeometry")

    def noise(scale, detail):
        n = nt.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value, n.inputs["Detail"].default_value = scale, detail
        nt.links.new(geo.outputs["Position"], n.inputs["Vector"])
        return n.outputs["Fac"]

    pool = nt.nodes.new("ShaderNodeMapRange")  # the hollows: wide, soft-edged patches a few metres across
    pool.interpolation_type = "SMOOTHSTEP"
    pool.inputs["From Min"].default_value, pool.inputs["From Max"].default_value = WET_POOLS
    pool.inputs["To Min"].default_value, pool.inputs["To Max"].default_value = 0.0, wet * pools
    nt.links.new(noise(0.11, 3.0), pool.inputs["Value"])
    pool = pool.outputs["Result"]
    damp = mix_colour(nt, 1.0, base, (1.0 - 0.4 * wet,) * 3, "MULTIPLY")
    nt.links.new(mix_colour(nt, pool, damp, (0.55, 0.55, 0.55), "MULTIPLY"), bsdf.inputs["Base Color"])
    nt.links.new(mix_float(nt, pool, dry_roughness + (WET_ROUGHNESS - dry_roughness) * wet, 0.015), bsdf.inputs["Roughness"])
    # the grain of the surface breaks a reflection up into a streak; standing water lies flat
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = 0.02
    nt.links.new(noise(7.0, 2.0), bump.inputs["Height"])
    nt.links.new(mix_float(nt, pool, 0.3, 0.0), bump.inputs["Strength"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])


GRID_ANGLE = 0.0  # which way the street grid runs (radians, modulo a quarter turn); set once the roads are in
# per kind of ground: (scale, detail, weight) of its grain, blotches and patches; scale is per metre
GROUND = {
    "asphalt": ((28.0, 4.0, 0.7), (1.3, 3.0, 0.4), (0.08, 2.0, 0.3)),
    "paving": ((22.0, 4.0, 0.4), (0.9, 3.0, 0.24), (0.06, 2.0, 0.16)),
    "grass": ((3.0, 5.0, 0.6), (0.25, 4.0, 0.5), (0.04, 2.0, 0.45)),
}
SLAB = 1.5  # metres: a pavement flag


def street_bearing(obj):
    """The direction most road edges run in, so that paving joints lie along the kerb."""
    co = np.empty(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3) @ np.array(obj.matrix_world)[:3, :3].T
    ed = np.empty(len(obj.data.edges) * 2, dtype=np.int32)
    obj.data.edges.foreach_get("vertices", ed)
    d = co[ed[1::2], :2] - co[ed[0::2], :2]
    hist, edges = np.histogram(np.degrees(np.arctan2(d[:, 1], d[:, 0])) % 90.0, bins=90, range=(0, 90), weights=d[:, 0] ** 2 + d[:, 1] ** 2)
    return math.radians(edges[np.argmax(hist)] + 0.5)


def ground_detail(nt, bsdf, base, kind, roughness, relief=True):
    """What a flat colour lacks from close by: the grain, blotches, seams and sealed cracks of asphalt, the
    flags, joints and gum spots of a pavement, the mottling of grass. Fine detail fades with distance from
    the camera, where it would only flicker. Returns the colour; sets the roughness, and the relief
    unless a wet surface brings its own."""
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    position = geo.outputs["Position"]
    cam = nt.nodes.new("ShaderNodeCameraData")

    def near(reach):  # 1 at the lens, 0 from reach metres on
        n = nt.nodes.new("ShaderNodeMapRange")
        n.inputs["From Min"].default_value, n.inputs["From Max"].default_value = 0.0, reach
        n.inputs["To Min"].default_value, n.inputs["To Max"].default_value = 1.0, 0.0
        nt.links.new(cam.outputs["View Distance"], n.inputs["Value"])
        return n.outputs["Result"]

    def noise(scale, detail, vector=position):
        n = nt.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value, n.inputs["Detail"].default_value = scale, detail
        nt.links.new(vector, n.inputs["Vector"])
        return n

    def spread(scale, detail):  # noise keeps to the middle of 0..1: stretched to fill it
        n = nt.nodes.new("ShaderNodeMapRange")
        n.inputs["From Min"].default_value, n.inputs["From Max"].default_value = 0.27, 0.73
        nt.links.new(noise(scale, detail).outputs["Fac"], n.inputs["Value"])
        return n.outputs["Result"]

    (fs, fd, fw), (ms, md, mw), (bs, bd, bw) = GROUND[kind]
    # the grain at two sizes: the smaller alone is lost to the denoiser a few metres from the lens
    fine = M("MULTIPLY", M("ADD", spread(fs, fd), spread(fs / 4.0, fd)), 0.5)
    mid, big = spread(ms, md), spread(bs, bd)
    fine_w = M("MULTIPLY", near(60.0 if kind == "grass" else 35.0), fw)
    shade = M("ADD", M("ADD", M("MULTIPLY", M("SUBTRACT", fine, 0.5), fine_w), M("MULTIPLY_ADD", mid, mw, 1.0 - mw / 2)), M("MULTIPLY_ADD", big, bw, -bw / 2))
    height = M("ADD", M("MULTIPLY", fine, 0.6), M("MULTIPLY", mid, 0.4))
    if kind == "grass":
        base = mix_colour(nt, M("MULTIPLY", big, 0.9), base, (1.35, 1.12, 0.55), "MULTIPLY")  # drier, yellower stretches
        # the game's lawn green is a cartoon green under real sunlight: a little duller and darker (--grass-tone)
        hs = nt.nodes.new("ShaderNodeHueSaturation")
        hs.inputs["Saturation"].default_value, hs.inputs["Value"].default_value = 0.78, args.grass_tone
        nt.links.new(base, hs.inputs["Color"])
        base = hs.outputs["Color"]
    colour = mix_colour(nt, 1.0, base, shade, "MULTIPLY")
    if kind == "asphalt":
        # sealed cracks: the edges of irregular cells a few metres across, in some stretches of road only
        warp = nt.nodes.new("ShaderNodeVectorMath")
        warp.operation = "ADD"
        nt.links.new(position, warp.inputs[0])
        nt.links.new(noise(0.6, 2.0).outputs["Color"], warp.inputs[1])
        cells = nt.nodes.new("ShaderNodeTexVoronoi")
        cells.feature = "DISTANCE_TO_EDGE"
        cells.inputs["Scale"].default_value = 0.2
        nt.links.new(warp.outputs[0], cells.inputs["Vector"])
        crack = M("MULTIPLY", M("MULTIPLY", M("LESS_THAN", cells.outputs["Distance"], 0.004), M("GREATER_THAN", big, 0.52)), near(120.0))
        colour = mix_colour(nt, M("MULTIPLY", crack, 0.55), colour, (0.0, 0.0, 0.0))
    elif kind == "paving":
        grid = nt.nodes.new("ShaderNodeMapping")
        grid.inputs["Rotation"].default_value = (0.0, 0.0, -GRID_ANGLE)
        grid.inputs["Scale"].default_value = (1.0 / SLAB,) * 3
        nt.links.new(position, grid.inputs["Vector"])
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(grid.outputs[0], sep.inputs[0])
        gx, gy = sep.outputs["X"], sep.outputs["Y"]
        tint = M("MULTIPLY_ADD", white_noise(nt, M("FLOOR", gx), M("FLOOR", gy)), 0.16, 0.92)  # no two flags the same grey
        to_joint = M("MINIMUM", M("PINGPONG", gx, 0.5), M("PINGPONG", gy, 0.5))
        joint = M("MULTIPLY", M("LESS_THAN", to_joint, 0.009), near(150.0))
        gum = nt.nodes.new("ShaderNodeTexVoronoi")
        gum.inputs["Scale"].default_value = 2.2
        nt.links.new(position, gum.inputs["Vector"])
        spot = M("MULTIPLY", M("MULTIPLY", M("LESS_THAN", gum.outputs["Distance"], 0.045), M("GREATER_THAN", gum.outputs["Color"], 0.6)), near(50.0))
        colour = mix_colour(nt, 1.0, colour, tint, "MULTIPLY")
        colour = mix_colour(nt, M("MAXIMUM", M("MULTIPLY", joint, 0.6), M("MULTIPLY", spot, 0.45)), colour, (0.0, 0.0, 0.0))
        height = M("MULTIPLY", height, M("SUBTRACT", 1.0, joint))
        # from some way off, a patchwork of plots instead of one grey slab (SURFACE == 1 in src/shaders.js)
        colour = blender_street.paving_patchwork(nt, colour, GRID_ANGLE)
    nt.links.new(M("MULTIPLY_ADD", mid, 0.24, roughness - 0.12), bsdf.inputs["Roughness"])
    if relief:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Distance"].default_value = 0.05 if kind == "grass" else 0.012
        nt.links.new(height, bump.inputs["Height"])
        nt.links.new(near(80.0), bump.inputs["Strength"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return colour


def plain_material(obj, roughness=0.9, wet=0.0, kind=None):
    mat, nt, bsdf = new_material(obj.name)
    base = vertex_colour(nt, obj)
    bsdf.inputs["Roughness"].default_value = roughness
    if kind and args.ground_detail:
        base = ground_detail(nt, bsdf, base, kind, roughness, relief=wet <= 0)
    nt.links.new(base, bsdf.inputs["Base Color"])
    if wet > 0:
        wet_surface(nt, bsdf, base, roughness, wet, pools=0.6)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


# Night is lit by hand rather than measured: these levels and NIGHT_EXPOSURE belong together. A lit window
# is a few stops over mid-grey; a street lamp makes a pool about as bright as mid-grey on the pavement.
LAMP_GLOW, NIGHT_EXPOSURE = args.lamp_glow, -1.0  # (and WINDOW_GLOW in blender_facade.py)
HEADLIGHT, HEADLIGHT_SEEN = 4000.0, 700.0  # what a headlamp throws on the road, and how bright the lamp itself looks
TREE_FILL = 0.24  # night: the glow a tree's leaves keep from the street's lamps and windows
TOWER_GLOW = args.tower_glow  # night: Tokyo Tower / Skytree floodlight, times the per-vertex glow (towers.js values are ~0.3-1)
FAR_ROAD_GLOW = 6.0  # night: the far main roads' glow, times the game's emissive colour
WET_ROUGHNESS, WET_POOLS = 0.22, (0.5, 0.64)  # wet asphalt between the pools; the noise levels a pool forms between
DAYLIGHT_EXPOSURE = -2.6  # stops: what the meter gives for a sunlit skyline under this sky
# the meter's mid-grey. Upstream's 0.2 suited Manhattan's brick and brownstone; Tokyo's pale tile and render
# came out burnt white beside the game's picture, so it is metered half a stop down.
DAY_MID = 0.14


# The shot's clock, for anything that moves by itself (the screens of Times Square): a Value node in each
# tree that wants one, keyed to run in seconds over the shot.
CLOCKS = []


def clock_of(nt):
    node = nt.nodes.new("ShaderNodeValue")
    node.label = "clock"
    node.outputs[0].default_value = args.time
    CLOCKS.append(node)
    return node.outputs[0]


PAINT_WHITE, PAINT_ORANGE = (0.6, 0.6, 0.56), (0.72, 0.32, 0.012)  # worn white; the no-overtaking orange
CENTRE_DASHED, CENTRE_SOLID, CENTRE_ORANGE = 1, 2, 3  # flags // 8, as CENTRE in src/road-layout.js


def road_material(obj, zebra=False):
    """Asphalt with the game's road paint (Japanese, as the MARKS shader in src/shaders.js draws it): a
    white centre line (dashed with one lane each way, solid with more, orange where overtaking is banned,
    none on narrow streets), white dashed lane lines, white edge lines, thick white stop lines on the half
    driving towards the junction, nothing inside junctions; or the bars of a crossing."""
    mat, nt, bsdf = new_material(obj.name)
    base = vertex_colour(nt, obj)
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    bsdf.inputs["Roughness"].default_value = 0.82
    worn = 1.0  # how much of the paint is left: it wears off in patches
    if args.ground_detail:
        base = ground_detail(nt, bsdf, base, "asphalt", 0.82, relief=args.wet <= 0)
        wear = nt.nodes.new("ShaderNodeTexNoise")
        wear.inputs["Scale"].default_value, wear.inputs["Detail"].default_value = 4.0, 4.0
        nt.links.new(nt.nodes.new("ShaderNodeNewGeometry").outputs["Position"], wear.inputs["Vector"])
        left = nt.nodes.new("ShaderNodeMapRange")
        left.inputs["From Min"].default_value, left.inputs["From Max"].default_value = 0.34, 0.5
        left.inputs["To Min"].default_value, left.inputs["To Max"].default_value = 0.45, 1.0
        nt.links.new(wear.outputs["Fac"], left.inputs["Value"])
        worn = left.outputs["Result"]
    # across: metres from the centre line (or the middle of a one-way street's lanes), + to the right of the
    # drawing direction; along: metres from the start of the stretch
    across, along = uv_pair(nt, "UVMap")
    if zebra:
        # bars 45 cm wide with 45 cm gaps, lying the way the cars drive
        base = mix_colour(nt, M("MULTIPLY", M("LESS_THAN", M("FRACT", M("DIVIDE", along, 0.9)), 0.5), worn), base, PAINT_WHITE)
    else:
        length, lane_raw = uv_pair(nt, "UVMap.001")
        lanes, flags = uv_pair(nt, "UVMap.002")
        edge_at, _ = uv_pair(nt, "UVMap.003")  # the edge lines, this far either side of the centre
        lane = M("MAXIMUM", lane_raw, 0.1)
        one_way = M("MODULO", flags, 2.0)
        two_way = M("SUBTRACT", 1.0, one_way)
        j0 = M("MODULO", M("FLOOR", M("DIVIDE", flags, 2.0)), 2.0)  # junction at the start of this stretch
        j1 = M("MODULO", M("FLOOR", M("DIVIDE", flags, 4.0)), 2.0)  # ... and at its end
        centre_kind = M("MODULO", M("FLOOR", M("DIVIDE", flags, 8.0)), 4.0)
        to_end = M("SUBTRACT", length, along)
        clear = M("GREATER_THAN", M("MINIMUM", mix_float(nt, j0, 1000.0, along), mix_float(nt, j1, 1000.0, to_end)), 9.0)
        painted = M("GREATER_THAN", lanes, 0.5)
        side = M("ABSOLUTE", across)
        dash = M("LESS_THAN", M("FRACT", M("DIVIDE", M("SUBTRACT", along, 9.5), 10.0)), 0.5)  # 5 m of line, 5 m of gap
        # lane lines: dashed, between lanes going the same way
        u = mix_float(nt, one_way, M("DIVIDE", side, lane), M("ADD", M("DIVIDE", across, lane), M("MULTIPLY", lanes, 0.5)))
        k = M("ROUND", u)
        on_line = M("LESS_THAN", M("MULTIPLY", M("ABSOLUTE", M("SUBTRACT", u, k)), lane), 0.075)
        between = M("MULTIPLY", M("GREATER_THAN", k, 0.5), M("LESS_THAN", k, M("SUBTRACT", lanes, 0.5)))
        divider = M("MULTIPLY", M("MULTIPLY", on_line, between), dash)
        # edge lines, a shoulder's width in from the kerb (or the parking strip)
        edge = M("LESS_THAN", M("ABSOLUTE", M("SUBTRACT", side, edge_at)), 0.075)
        white = M("MULTIPLY", M("MULTIPLY", M("MAXIMUM", divider, edge), clear), painted)
        # the centre line
        centre = M("MULTIPLY", M("MULTIPLY", M("MULTIPLY", two_way, clear), painted), M("LESS_THAN", side, 0.075))
        centre = M("MULTIPLY", centre, M("GREATER_THAN", centre_kind, 0.5))
        centre = M("MULTIPLY", centre, mix_float(nt, M("LESS_THAN", centre_kind, 1.5), 1.0, dash))
        orange = M("GREATER_THAN", centre_kind, 2.5)
        white = M("MAXIMUM", white, M("MULTIPLY", centre, M("SUBTRACT", 1.0, orange)))
        orange = M("MULTIPLY", centre, orange)
        # stop lines (45 cm), just short of a junction, on the half of the road driving towards it: traffic
        # heading for the end of the stretch keeps to DRIVE_SIDE of the centre (across is + to the right of the
        # drawing direction), traffic heading for the start to the other side. A one-way street, or a narrow
        # one with no centre line, has them right across.
        in_lanes = M("LESS_THAN", side, edge_at)
        whole = M("MAXIMUM", one_way, M("LESS_THAN", centre_kind, 0.5))
        ours = M("MULTIPLY", across, float(DRIVE_SIDE))
        stop_end = M("MULTIPLY", M("MULTIPLY", j1, M("LESS_THAN", M("ABSOLUTE", M("SUBTRACT", to_end, 9.3)), 0.225)), M("MAXIMUM", whole, M("GREATER_THAN", ours, 0.0)))
        stop_start = M("MULTIPLY", M("MULTIPLY", M("MULTIPLY", two_way, j0), M("LESS_THAN", M("ABSOLUTE", M("SUBTRACT", along, 9.3)), 0.225)), M("MAXIMUM", whole, M("LESS_THAN", ours, 0.0)))
        stop = M("MULTIPLY", M("MULTIPLY", M("MAXIMUM", stop_end, stop_start), in_lanes), painted)
        if args.ground_detail:
            # the darker strip engines drip down the middle of each lane
            off_centre = M("MULTIPLY", M("ABSOLUTE", M("SUBTRACT", M("FRACT", u), 0.5)), lane)
            drip = nt.nodes.new("ShaderNodeMapRange")
            drip.inputs["From Min"].default_value, drip.inputs["From Max"].default_value = 0.15, 0.7
            drip.inputs["To Min"].default_value, drip.inputs["To Max"].default_value = 0.3, 0.0
            nt.links.new(off_centre, drip.inputs["Value"])
            base = mix_colour(nt, M("MULTIPLY", M("MULTIPLY", drip.outputs["Result"], painted), in_lanes), base, (0.0, 0.0, 0.0))
            # repaired patches, iron covers and drain gratings (the first MARKS block of src/shaders.js)
            _, road_kind = uv_pair(nt, "UVMap.003")
            base = blender_street.road_life(nt, base, across, along, length, lane_raw, lanes, edge_at, road_kind)
        base = mix_colour(nt, M("MULTIPLY", M("MAXIMUM", white, stop), worn), base, PAINT_WHITE)
        base = mix_colour(nt, M("MULTIPLY", orange, worn), base, PAINT_ORANGE)
    nt.links.new(base, bsdf.inputs["Base Color"])
    if args.wet > 0:
        wet_surface(nt, bsdf, base, 0.82, args.wet)
    obj.data.materials.clear()
    obj.data.materials.append(mat)


WIND = math.radians(35.0)  # the way the ripples on the rivers run, as an angle from +x


def water_material(obj):
    """A river in a breeze: swell, waves and chop, each drifting downwind and each fading out where it
    would be finer than a pixel, with the surface turning rougher there instead, so that a reflection is
    drawn out into a streak rather than standing in the water as in a mirror."""
    mat, nt, bsdf = new_material("water")
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    bsdf.inputs["Base Color"].default_value = (0.012, 0.045, 0.07, 1)
    bsdf.inputs["IOR"].default_value = 1.33
    distance = nt.nodes.new("ShaderNodeCameraData").outputs["View Distance"]
    clock = clock_of(nt)

    def fade(start, end):  # 1 up to start metres from the lens, 0 from end metres on
        n = nt.nodes.new("ShaderNodeMapRange")
        n.interpolation_type = "SMOOTHSTEP"
        n.inputs["From Min"].default_value, n.inputs["From Max"].default_value = start, end
        n.inputs["To Min"].default_value, n.inputs["To Max"].default_value = 1.0, 0.0
        nt.links.new(distance, n.inputs["Value"])
        return n.outputs["Result"]

    position = nt.nodes.new("ShaderNodeNewGeometry").outputs["Position"]
    normal = None
    # (waves per metre, height in metres, metres a second downwind, where it fades out)
    for scale, height, speed, (start, end) in ((0.07, 0.3, 1.6, (1500.0, 6000.0)), (0.32, 0.1, 0.9, (350.0, 1600.0)), (1.5, 0.028, 0.5, (90.0, 420.0))):
        drift = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(M("MULTIPLY", clock, -speed), drift.inputs["X"])
        grid = nt.nodes.new("ShaderNodeMapping")
        grid.vector_type = "POINT"
        grid.inputs["Rotation"].default_value = (0.0, 0.0, -WIND)
        grid.inputs["Scale"].default_value = (1.0, 0.45, 1.0)  # crests lie across the wind
        nt.links.new(position, grid.inputs["Vector"])
        moved = nt.nodes.new("ShaderNodeVectorMath")
        moved.operation = "ADD"
        nt.links.new(grid.outputs[0], moved.inputs[0])
        nt.links.new(drift.outputs[0], moved.inputs[1])
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.noise_dimensions = "4D"
        noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = scale, 2.0
        nt.links.new(moved.outputs[0], noise.inputs["Vector"])
        nt.links.new(M("MULTIPLY", clock, 0.35 * speed), noise.inputs["W"])  # and they change shape as they go
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Distance"].default_value = height
        nt.links.new(fade(start, end), bump.inputs["Strength"])
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        if normal is not None:
            nt.links.new(normal, bump.inputs["Normal"])
        normal = bump.outputs["Normal"]
    nt.links.new(normal, bsdf.inputs["Normal"])
    nt.links.new(M("MULTIPLY_ADD", fade(60.0, 1800.0), -0.2, 0.24), bsdf.inputs["Roughness"])  # 0.04 close by, 0.24 far off
    obj.data.materials.clear()
    obj.data.materials.append(mat)


BED_LIMIT = 1500.0  # square metres of green within about 50 m: with less than this around it, a patch is a planted bed, not a lawn


def green_nearby(obj, cell=20.0, reach=2):
    """For each face, how much of the mesh lies in the 100 m square around it. (Connected patches would
    not do: a park's lawns are many pieces that touch without sharing corners.)"""
    me = obj.data
    count = len(me.polygons)
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    corner = np.empty(len(me.loops), dtype=np.int32)
    me.loops.foreach_get("vertex_index", corner)
    total, area, centre = np.empty(count, dtype=np.int32), np.empty(count), np.empty(count * 3)
    me.polygons.foreach_get("loop_total", total)
    me.polygons.foreach_get("area", area)
    me.polygons.foreach_get("center", centre)
    centre = centre.reshape(-1, 3)
    # a face's area is counted at its centre and at each of its corners, so a long one is not all in one place
    share = area / (total + 1)
    points = np.concatenate((centre[:, :2], co[corner, :2]))
    weights = np.concatenate((share, np.repeat(share, total)))
    low = points.min(axis=0) - cell * reach
    size = np.ceil((points.max(axis=0) - low) / cell).astype(int) + reach + 1
    at = ((points - low) / cell).astype(int)
    grid = np.zeros(size)
    np.add.at(grid, (at[:, 0], at[:, 1]), weights)
    around = np.zeros_like(grid)
    for dx in range(-reach, reach + 1):
        for dy in range(-reach, reach + 1):
            around += np.roll(np.roll(grid, dx, axis=0), dy, axis=1)  # (the margin left around the grid keeps this from wrapping)
    return around[at[:count, 0], at[:count, 1]], area


def planted_beds(obj):
    """A small rectangle of lawn in a Midtown pavement reads as a green sticker. Such patches become what
    is really there: a bed of low evergreen planting, dark and uneven."""
    nearby, area = green_nearby(obj)
    small = nearby < BED_LIMIT
    if not small.any():
        return
    mat, nt, bsdf = new_material("planted bed")
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    position = nt.nodes.new("ShaderNodeNewGeometry").outputs["Position"]

    def noise(scale, detail):
        n = nt.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value, n.inputs["Detail"].default_value, n.inputs["Roughness"].default_value = scale, detail, 0.65
        nt.links.new(position, n.inputs["Vector"])
        spread = nt.nodes.new("ShaderNodeMapRange")
        spread.inputs["From Min"].default_value, spread.inputs["From Max"].default_value = 0.3, 0.7
        nt.links.new(n.outputs["Fac"], spread.inputs["Value"])
        return spread.outputs["Result"]

    clumps, leaves, stretch = noise(1.1, 3.0), noise(7.0, 3.0), noise(0.12, 2.0)
    colour = mix_colour(nt, clumps, (0.012, 0.024, 0.01), (0.04, 0.075, 0.022))  # the gaps between plants, their tops
    colour = mix_colour(nt, M("MULTIPLY", leaves, 0.5), colour, (0.075, 0.11, 0.035))
    colour = mix_colour(nt, M("MULTIPLY", stretch, 0.35), colour, (0.05, 0.06, 0.03))
    nt.links.new(colour, bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.55
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = 0.35
    nt.links.new(M("ADD", clumps, M("MULTIPLY", leaves, 0.3)), bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    obj.data.materials.append(mat)
    index = np.zeros(len(area), dtype=np.int32)
    index[small] = 1
    obj.data.polygons.foreach_set("material_index", index)
    log("planted beds: %d of %d faces, %d of %d m2 of green" % (int(small.sum()), len(area), int(area[small].sum()), int(area.sum())))



def tower_material(obj, glow):
    """Tokyo Tower and Skytree (src/towers.js): the paint is the vertex colour (international orange and
    white, Skytree's pale steel); at night each vertex gives off the light stored in UVMap (r, g) and
    UVMap.001 (b), as the game adds it to the material's emission. glow: scene.json towers[].glow."""
    mat, nt, bsdf = new_material(obj.name)
    nt.links.new(vertex_colour(nt, obj), bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.5  # painted steel: a soft sheen along the tubes
    if args.night > 0 and glow:
        r, g = uv_pair(nt, glow["uv"][0])
        b, _ = uv_pair(nt, glow["uv"][1])
        comb = nt.nodes.new("ShaderNodeCombineColor")
        nt.links.new(r, comb.inputs[0])
        nt.links.new(g, comb.inputs[1])
        nt.links.new(b, comb.inputs[2])
        k = TOWER_GLOW * glow.get("strength", 1.0) * args.night
        if args.tower_peak > 0:
            # each channel x k, rolled off towards --tower-peak: peak (1 - exp(-x k / peak))
            P = args.tower_peak
            roll = nt.nodes.new("ShaderNodeCombineColor")
            for ch, src in enumerate((r, g, b)):
                e = math_node(nt, "EXPONENT", math_node(nt, "MULTIPLY", src, -k / P))
                nt.links.new(math_node(nt, "MULTIPLY", math_node(nt, "SUBTRACT", 1.0, e), P), roll.inputs[ch])
            nt.links.new(roll.outputs[0], bsdf.inputs["Emission Color"])
            k = 1.0
        else:
            nt.links.new(comb.outputs[0], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = k
        if WAVES:
            # during the light show the tower's own lights pulse, in bands climbing it (src/towers.js):
            # x (1 + on x (0.15 + 1.1 (0.5 + 0.5 sin(2.4 t - 0.03 y))^4)), on = behind the show's front
            F = blender_facade
            F.E.nt = nt
            _, on, t = F.show_field(WAVES, clock_of)
            geo, sep = nt.nodes.new("ShaderNodeNewGeometry"), nt.nodes.new("ShaderNodeSeparateXYZ")
            nt.links.new(geo.outputs["Position"], sep.inputs[0])
            wave = F.op("POWER", 0.5 + 0.5 * F.op("SINE", t * 2.4 - F.E(sep.outputs["Z"]) * 0.03), 4.0)
            pulse = 1.0 + on * (0.15 + 1.1 * wave)
            F.put(bsdf.inputs["Emission Strength"], pulse * k)
    obj.data.materials.clear()
    obj.data.materials.append(mat)


# Tokyo Station (src/station.js): material code in TEXCOORD_1.y -> (roughness, metallic, specular)
STATION_FINISH = {0: (0.85, 0.0, 0.4), 1: (0.6, 0.0, 0.5), 2: (0.38, 0.0, 0.6), 3: (0.04, 0.0, 0.5), 4: (0.35, 0.8, 0.5), 5: (0.08, 0.0, 0.5), 6: (0.55, 0.0, 0.5)}


def station_material(obj):
    """Tokyo Station's Marunouchi building, built in code: COLOR_0 paint; TEXCOORD_0 (glow r, g), TEXCOORD_1
    (glow b, material: 0 brick, 1 white stone and sashes, 2 slate, 3 window glass, 4 metal, 5 canopy glass,
    6 granite plinth). At night the floodlit walls and lit windows give off their glow (x --station-glow)."""
    mat, nt, bsdf = new_material(obj.name)
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    base = vertex_colour(nt, obj)
    r, g = uv_pair(nt, "UVMap")
    b, code = uv_pair(nt, "UVMap.001")
    code = M("ROUND", code)
    is_ = lambda k: M("LESS_THAN", M("ABSOLUTE", M("SUBTRACT", code, float(k))), 0.5)
    rough, metal, spec = 0.85, 0.0, 0.4
    rough_s, metal_s, spec_s = 0.85, 0.0, 0.4
    for k, (ro, me, sp_) in STATION_FINISH.items():
        rough_s = mix_float(nt, is_(k), rough_s, ro)
        metal_s = mix_float(nt, is_(k), metal_s, me)
        spec_s = mix_float(nt, is_(k), spec_s, sp_)
    # brick: each course a little different, the mortar showing close up (a noise stands in for the bond)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    n = nt.nodes.new("ShaderNodeTexNoise")
    n.inputs["Scale"].default_value, n.inputs["Detail"].default_value = 3.0, 3.0
    nt.links.new(geo.outputs["Position"], n.inputs["Vector"])
    base = mix_colour(nt, M("MULTIPLY", is_(0), 1.0), base, mix_colour(nt, 1.0, base, M("MULTIPLY_ADD", n.outputs["Fac"], 0.35, 0.82), "MULTIPLY"))
    base = mix_colour(nt, is_(3), base, (0.015, 0.018, 0.022))  # window glass: dark, glossy
    nt.links.new(base, bsdf.inputs["Base Color"])
    nt.links.new(rough_s, bsdf.inputs["Roughness"])
    nt.links.new(metal_s, bsdf.inputs["Metallic"])
    nt.links.new(spec_s, bsdf.inputs["Specular IOR Level"])
    if args.night > 0:
        comb = nt.nodes.new("ShaderNodeCombineColor")
        nt.links.new(r, comb.inputs[0])
        nt.links.new(g, comb.inputs[1])
        nt.links.new(b, comb.inputs[2])
        nt.links.new(comb.outputs[0], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = args.station_glow * args.night
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def far_tower_material(obj):
    """The far silhouettes of Tokyo Tower / Skytree (src/far-city.js): paint by day; at night the game turns
    them to their light colour: Tokyo Tower's lattice sodium orange (white bands pale gold), Skytree pale
    blue-white. Both are in one mesh: told apart by where they stand (faces grouped on a 300 m grid) and
    height (only Skytree rises past 400 m)."""
    obj.data.materials.clear()
    for label, light in (("tokyo tower", (1.0, 0.62, 0.35)), ("skytree", (0.55, 0.8, 1.0))):
        mat, nt, bsdf = new_material("%s %s" % (obj.name, label))
        paint = vertex_colour(nt, obj)
        nt.links.new(paint, bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.6
        if args.night > 0:
            glow = mix_colour(nt, 1.0, paint, light, "MULTIPLY") if label == "tokyo tower" else mix_colour(nt, 0.8, paint, light)
            nt.links.new(glow, bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = TOWER_GLOW * 0.9 * args.night
        obj.data.materials.append(mat)
    me = obj.data
    centre = np.empty(len(me.polygons) * 3)
    me.polygons.foreach_get("center", centre)
    centre = centre.reshape(-1, 3)
    cell = np.floor(centre[:, :2] / 300.0).astype(np.int64)
    key = cell[:, 0] * 1000003 + cell[:, 1]
    index = np.zeros(len(centre), dtype=np.int32)
    for k in np.unique(key):
        pick = key == k
        index[pick] = 1 if centre[pick, 2].max() > 400.0 else 0
    me.polygons.foreach_set("material_index", index)
    log("far towers: %d faces Tokyo Tower, %d Skytree" % (int((index == 0).sum()), int((index == 1).sum())))


SIGN_IMAGES = {}


def sign_material(obj, part):
    """Street signs (src/signs.js, exported by export-blender.mjs): UVMap = the picture in its atlas,
    UVMap.001 = (glow, kind). By day a printed acrylic panel (the picture, a slight gloss); at night the
    picture is the light, coloured panels a little stronger than white ones (as the game: x (1.25 - 0.5
    lum)), times the sign's glow and --sign-glow. Screens glow day and night (dimmer by day, set after
    the exposure). Frames: dark painted metal."""
    if part == "facades":  # Ginza's lit flagship facades
        return blender_street.facades_material(obj)
    if part == "screens" and "UVMap.003" in obj.data.uv_layers and (data.get("signs") or {}).get("screenProgramme"):
        # (a newer export: the screens play their adverts, blender_street.screen_material)
        return blender_street.screen_material(obj, clock_of, args.screen_glow, args.screen_day)
    mat, nt, bsdf = new_material(obj.name)
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    if part == "frames":
        bsdf.inputs["Base Color"].default_value = (0.045, 0.045, 0.05, 1)
        bsdf.inputs["Metallic"].default_value = 0.5
        bsdf.inputs["Roughness"].default_value = 0.45
        # kind 5 (Ginza's lit brand facades, src/signs.js facade()) travel as bare frames: by day pale glass
        # fins (the game: 0.62-0.8 grey), at night warm light from behind (tint 1.0, 0.84, 0.62 x glow)
        glow, kind = uv_pair(nt, "UVMap.001")
        is5 = M("LESS_THAN", M("ABSOLUTE", M("SUBTRACT", kind, 5.0)), 0.5)
        nt.links.new(mix_colour(nt, is5, (0.045, 0.045, 0.05), lin3((0.7, 0.7, 0.68))), bsdf.inputs["Base Color"])
        nt.links.new(mix_float(nt, is5, 0.45, 0.18), bsdf.inputs["Roughness"])
        nt.links.new(mix_float(nt, is5, 0.5, 0.0), bsdf.inputs["Metallic"])
        if args.night > 0:
            lit = M("MULTIPLY", is5, M("MAXIMUM", glow, 0.5))
            bsdf.inputs["Emission Color"].default_value = (*lin3((1.0, 0.84, 0.62)), 1)
            nt.links.new(M("MULTIPLY", lit, 0.6 * args.sign_glow * args.night), bsdf.inputs["Emission Strength"])
    else:
        atlas = (data.get("signs") or {}).get("atlases", {}).get(part)
        path = os.path.join(args.root, atlas) if atlas else None
        if not path or not os.path.exists(path):
            log("signs: no atlas for %s (%s): plain panels" % (part, path))
            picture = (0.5, 0.5, 0.5)
        else:
            img = SIGN_IMAGES.get(path) or bpy.data.images.load(path)
            SIGN_IMAGES[path] = img
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image, tex.interpolation = img, "Cubic"
            uvn = nt.nodes.new("ShaderNodeUVMap")
            uvn.uv_map = "UVMap"
            nt.links.new(uvn.outputs["UV"], tex.inputs["Vector"])
            picture = tex.outputs["Color"]
        glow, _kind = uv_pair(nt, "UVMap.001")
        if part == "screens":
            # an LED wall: black when off, its picture its light
            bsdf.inputs["Base Color"].default_value = (0.01, 0.01, 0.012, 1)
            bsdf.inputs["Roughness"].default_value = 0.3
            if isinstance(picture, tuple):
                bsdf.inputs["Emission Color"].default_value = (*picture, 1)
            else:
                nt.links.new(picture, bsdf.inputs["Emission Color"])
            if args.night > 0:
                bsdf.inputs["Emission Strength"].default_value = args.screen_glow * args.night + args.screen_day * 2.0 ** -EV * (1 - args.night)
            else:
                SCREEN_DAY.append(bsdf.inputs["Emission Strength"])
        else:
            if isinstance(picture, tuple):
                bsdf.inputs["Base Color"].default_value = (*picture, 1)
            else:
                nt.links.new(picture, bsdf.inputs["Base Color"])
            bsdf.inputs["Roughness"].default_value = 0.32
            bsdf.inputs["Coat Weight"].default_value = 0.25
            if args.night > 0 and not isinstance(picture, tuple):
                dot = nt.nodes.new("ShaderNodeVectorMath")
                dot.operation = "DOT_PRODUCT"
                nt.links.new(picture, dot.inputs[0])
                dot.inputs[1].default_value = (0.2126, 0.7152, 0.0722)
                nt.links.new(picture, bsdf.inputs["Emission Color"])
                nt.links.new(M("MULTIPLY", M("MULTIPLY", glow, M("MULTIPLY_ADD", dot.outputs["Value"], -0.5, 1.25)), args.sign_glow * args.night), bsdf.inputs["Emission Strength"])
    mat.cycles.emission_sampling = "FRONT" if part != "frames" else ("FRONT" if args.night > 0 else "NONE")
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def rail_bed_material(obj):
    """The trackbed (src/rails.js bedMaterial): ballast in its vertex colour with concrete sleepers every
    0.6 m and two rails 1.067 m apart, from UVMap = (across, along) in metres; across is 99 off the bed."""
    mat, nt, bsdf = new_material(obj.name)
    M = lambda op, a, b=None, c=None: math_node(nt, op, a, b, c)
    across, along = uv_pair(nt, "UVMap")
    ac = M("ABSOLUTE", across)
    base = vertex_colour(nt, obj)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    stones = nt.nodes.new("ShaderNodeTexNoise")
    stones.inputs["Scale"].default_value, stones.inputs["Detail"].default_value = 6.0, 3.0
    nt.links.new(geo.outputs["Position"], stones.inputs["Vector"])
    base = mix_colour(nt, 1.0, base, M("MULTIPLY_ADD", stones.outputs["Fac"], 0.5, 0.75), "MULTIPLY")
    core = M("LESS_THAN", ac, 1.0)
    sleeper = M("LESS_THAN", M("ABSOLUTE", M("SUBTRACT", M("FRACT", M("DIVIDE", along, 0.6)), 0.5)), 0.2)  # 0.24 m of 0.6
    base = mix_colour(nt, M("MULTIPLY", M("MULTIPLY", core, sleeper), 0.9), base, (0.32, 0.31, 0.28))
    r = M("ABSOLUTE", M("SUBTRACT", ac, 0.535))
    web = M("LESS_THAN", r, 0.075)
    head = M("LESS_THAN", r, 0.035)
    base = mix_colour(nt, M("MULTIPLY", web, 0.75), base, (0.045, 0.033, 0.025))
    base = mix_colour(nt, M("MULTIPLY", head, 0.9), base, (0.45, 0.44, 0.42))
    nt.links.new(base, bsdf.inputs["Base Color"])
    nt.links.new(mix_float(nt, head, 0.92, 0.25), bsdf.inputs["Roughness"])
    nt.links.new(head, bsdf.inputs["Metallic"])
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def far_road_material(obj):
    """The far city's main roads: flat asphalt; at night the faint glow of their street lights on them
    (the game's emissive [0.11, 0.08, 0.045] for the far roads)."""
    mat = plain_material(obj, 0.85)
    if args.night > 0:
        bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Emission Color"].default_value = (*lin3((0.11, 0.08, 0.045)), 1.0)
        bsdf.inputs["Emission Strength"].default_value = FAR_ROAD_GLOW * args.night
    return mat


lin3 = lambda c: tuple(max(v, 0.0) ** 2.2 for v in c)

# how much a pixel covers (radians), for the street patterns' anti-aliasing (blender_street.pixel())
_fov = (json.loads(args.camera).get("fov", 60) if args.camera else (SHOT["frame"][0]["cam"]["fov"] if SHOT and SHOT.get("frame") else 60))
blender_street.PIXEL = math.radians(_fov) / max(args.height, 1)

# ------------------------------------------------------------------ the city
WAVES = (SHOT or {}).get("waves") or None  # the light show: [x, z, second it started], from tools/bake-shots.mjs
bpy.ops.import_scene.gltf(filepath=os.path.join(args.root, "city.glb"))
city = {o.name: o for o in scene.objects if o.type == "MESH"}
if args.no_far:
    for name in [n for n in city if n.startswith("far_")]:
        bpy.data.objects.remove(city.pop(name))
if not args.street:
    for name in [n for n in city if n.startswith("street_")]:
        bpy.data.objects.remove(city.pop(name))
log("city imported:", ", ".join("%s %d" % (n, len(o.data.polygons)) for n, o in city.items()))
if "roads" in city:
    GRID_ANGLE = street_bearing(city["roads"])
    log("street grid runs at %.1f degrees" % math.degrees(GRID_ANGLE))
    blender_facade.GRID_ANGLE = GRID_ANGLE
if os.path.exists(os.path.join(args.root, "ads.png")):
    blender_facade.ADS = os.path.join(args.root, "ads.png")
TOWER_GLOWS = {t["mesh"]: t.get("glow") for t in data.get("towers", [])}
blender_facade.BOXES = data.get("landmarkBoxes", [])  # (Tokyo Station's red brick: blender_facade.DRESS)
for name, obj in city.items():
    # Everything is flat-faced except the towers and the street's poles, wires and rails, whose tubes keep
    # the smooth normals the game gives them
    if not (name.startswith("tower_") or name in ("street_lamps", "street_signals", "street_poles", "street_wires", "street_guard", "street_bicycles")):
        obj.data.polygons.foreach_set("use_smooth", np.zeros(len(obj.data.polygons), dtype=bool))
    if name in ("buildings", "far_buildings"):
        log(name, "materials:", blender_facade.apply(obj, args.night, clock_of, WAVES))
    elif name in ("water", "far_water"):
        water_material(obj)
    elif name in ("roads", "elevated"):
        road_material(obj)
    elif name == "crossings":
        road_material(obj, zebra=True)
    elif name.startswith("tower_"):
        tower_material(obj, TOWER_GLOWS.get(name))
    elif name == "far_towers":
        far_tower_material(obj)
    elif name == "tokyostation":
        station_material(obj)
    elif name.startswith("signs_"):
        sign_material(obj, name[len("signs_"):])
    elif name == "street_pavement":
        blender_street.pavement_material(obj)
    elif name == "street_lots":
        blender_street.lot_material(obj)
    elif name == "street_paint":
        blender_street.paint_material(obj)
    elif name.startswith("street_"):
        blender_street.solid_material(obj, name[len("street_"):])
    elif name == "rails_trackbed":
        rail_bed_material(obj)
    elif name == "far_roads":
        far_road_material(obj)
    else:
        plain_material(obj, 1.0 if name in ("green", "ground", "far_green", "far_ground", "far_canopy") else 0.85,
                       wet=args.wet * 0.8 if name in ("hard", "foot") else 0.0,
                       kind={"green": "grass", "ground": "paving", "hard": "paving", "foot": "paving"}.get(name))
        if name == "green" and args.ground_detail:
            planted_beds(obj)
    if WAVES and name in ("ground", "green", "hard", "foot", "roads", "crossings", "elevated"):
        blender_facade.ground_show(obj.data.materials[0], WAVES, clock_of)

# ------------------------------------------------------------------ landmarks
def import_glb(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


def game_matrix(values):
    """A column-major 4x4 in game axes, as a Blender world transform for already-imported objects."""
    m = Matrix([[values[c * 4 + r] for c in range(4)] for r in range(4)])
    return GAME_TO_BLENDER @ m @ GAME_TO_BLENDER.inverted()


originals = []
for lm in data["landmarks"]:
    # The game's copy is cut down to tens of thousands of triangles with a 2K colour picture and nothing else.
    # The original it was made from (about two million triangles, 8K colour, roughness, metal and relief maps)
    # is used where it has been put beside it in raw/: the same shape and size, so the same placement fits.
    light = os.path.join(args.root, "models", lm["file"])
    full = os.path.join(os.path.dirname(light), "raw", os.path.basename(light))
    original = os.path.exists(full) and not args.game_models
    objs = import_glb(full if original else light)
    if original:
        originals.append(lm["id"])
    fit = game_matrix(lm["matrix"])
    for o in objs:
        if o.parent is None:
            o.matrix_world = fit @ o.matrix_world
    for o in objs:
        for mat in (o.data.materials if o.type == "MESH" else []):
            bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat and mat.node_tree else None
            if bsdf:
                if not (original and args.landmark_maps):  # colour only: one even, matt surface all over
                    for name in ("Roughness", "Metallic", "Normal"):
                        for link in list(bsdf.inputs[name].links):
                            mat.node_tree.links.remove(link)
                    bsdf.inputs["Roughness"].default_value = 0.6
                    bsdf.inputs["Metallic"].default_value = 0.0
                if args.night > 0:  # floodlit from below the crown, as these buildings are: warm, stronger towards the top
                    colour = bsdf.inputs["Base Color"].links
                    tex = colour[0].from_node if colour and colour[0].from_node.type == "TEX_IMAGE" else \
                        next((n for n in mat.node_tree.nodes if n.type == "TEX_IMAGE"), None)
                    if tex:
                        nt = mat.node_tree
                        geo, sep = nt.nodes.new("ShaderNodeNewGeometry"), nt.nodes.new("ShaderNodeSeparateXYZ")
                        nt.links.new(geo.outputs["Position"], sep.inputs[0])
                        rise = nt.nodes.new("ShaderNodeMapRange")
                        rise.interpolation_type = "SMOOTHSTEP"
                        rise.inputs["From Min"].default_value, rise.inputs["From Max"].default_value = 0.42 * lm["height"], 0.9 * lm["height"]
                        rise.inputs["To Min"].default_value, rise.inputs["To Max"].default_value = 0.22 * args.night, 1.5 * args.night
                        nt.links.new(sep.outputs["Z"], rise.inputs["Value"])
                        nt.links.new(mix_colour(nt, 1.0, tex.outputs["Color"], (1.0, 0.8, 0.52), "MULTIPLY"), bsdf.inputs["Emission Color"])
                        nt.links.new(rise.outputs["Result"], bsdf.inputs["Emission Strength"])
log("landmarks placed:", ", ".join(l["id"] for l in data["landmarks"]))
log("landmarks drawn from their originals:", ", ".join(originals) or "none")

# ------------------------------------------------------------------ trees
def scatter_trees():
    inst = np.array(data["trees"]["instances"], dtype=np.float64).reshape(-1, 5)
    # per-tree leaf tint (r, g, b), as the game tints its crowns; older exports have none
    tints = np.array(data["trees"].get("tints") or [1.0] * (3 * len(inst)), dtype=np.float64).reshape(-1, 3)
    sources = bpy.data.collections.new("tree sources")  # not linked to the scene: only instanced
    group = bpy.data.node_groups.new("scatter", "GeometryNodeTree")
    group.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    group.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group.interface.new_socket(name="Tree", in_out="INPUT", socket_type="NodeSocketObject")
    n = group.nodes
    gin, gout = n.new("NodeGroupInput"), n.new("NodeGroupOutput")
    info = n.new("GeometryNodeObjectInfo")
    info.inputs["As Instance"].default_value = True
    place = n.new("GeometryNodeInstanceOnPoints")
    size, turn = n.new("GeometryNodeInputNamedAttribute"), n.new("GeometryNodeInputNamedAttribute")
    size.data_type = turn.data_type = "FLOAT"
    size.inputs["Name"].default_value, turn.inputs["Name"].default_value = "tree_size", "tree_turn"
    euler, rot = n.new("ShaderNodeCombineXYZ"), n.new("FunctionNodeEulerToRotation")
    L = group.links.new
    L(gin.outputs["Geometry"], place.inputs["Points"])
    L(gin.outputs["Tree"], info.inputs["Object"])
    L(info.outputs["Geometry"], place.inputs["Instance"])
    L(turn.outputs["Attribute"], euler.inputs["Z"])
    L(euler.outputs["Vector"], rot.inputs["Euler"])
    L(rot.outputs["Rotation"], place.inputs["Rotation"])
    L(size.outputs["Attribute"], place.inputs["Scale"])
    L(place.outputs["Instances"], gout.inputs["Geometry"])

    total = 0
    for index, sp in enumerate(data["trees"]["species"]):
        if not sp["file"]:
            continue
        light = os.path.join(args.root, "models", sp["file"])
        full = os.path.join(os.path.dirname(light), "raw", os.path.basename(light))  # the originals, when they are there
        parts = [o for o in import_glb(full if os.path.exists(full) and not args.game_models else light) if o.type == "MESH"]
        for o in parts:
            o.data.transform(o.matrix_world)
            o.matrix_world = Matrix.Identity(4)
        bpy.context.view_layer.objects.active = parts[0]
        for o in bpy.data.objects:
            o.select_set(o in parts)
        if len(parts) > 1:
            bpy.ops.object.join()
        tree = bpy.context.view_layer.objects.active
        if args.smooth_trees:
            # the models are low-poly: flat-shaded, every leaf clump is a hard triangle close up
            try:
                with bpy.context.temp_override(object=tree, active_object=tree, selected_objects=[tree]):
                    bpy.ops.mesh.customdata_custom_splitnormals_clear()
            except Exception as e:
                log("tree normals kept:", e)
            tree.data.polygons.foreach_set("use_smooth", np.ones(len(tree.data.polygons), dtype=bool))
        # stand it on the origin at its trunk, scaled to the species' height (as the game does)
        co = np.empty(len(tree.data.vertices) * 3)
        tree.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        z0, z1 = co[:, 2].min(), co[:, 2].max()
        foot = co[co[:, 2] < z0 + (z1 - z0) * 0.06]
        k = sp["height"] / (z1 - z0)
        tree.data.transform(Matrix.Scale(k, 4) @ Matrix.Translation((-foot[:, 0].mean(), -foot[:, 1].mean(), -z0)))
        for c in tree.users_collection:
            c.objects.unlink(tree)
        sources.objects.link(tree)
        for mat in tree.data.materials:
            bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat and mat.node_tree else None
            # the 2026-11-27 tree models (public/models/trees/<species>_<n>.glb) have two materials, "bark" and
            # "leaves" (alpha-masked cards): known by name; the older ones share one texture for both
            named = (mat.name.split(".")[0] if mat else "")
            if bsdf and named == "bark":
                bsdf.inputs["Roughness"].default_value = 0.9
                bsdf.inputs["Metallic"].default_value = 0.0
                continue
            if bsdf:
                bsdf.inputs["Roughness"].default_value = 0.75 if named != "leaves" else 0.55
                bsdf.inputs["Metallic"].default_value = 0.0
                tex = next((n for n in mat.node_tree.nodes if n.type == "TEX_IMAGE"), None)
                if tex:  # the tint of each tree (point attribute "tree_tint", passed on to the instance)
                    # Bark and leaves share one texture in these models: the tint goes on the leaves only,
                    # told apart by colour (leaves green, g above r; bark brown or grey, r at or above g).
                    tnt = mat.node_tree
                    base = bsdf.inputs["Base Color"]
                    leaf = base.links[0].from_socket if base.is_linked else tex.outputs["Color"]
                    tint = tnt.nodes.new("ShaderNodeAttribute")
                    tint.attribute_type = "INSTANCER"
                    tint.attribute_name = "tree_tint"
                    rgb = tnt.nodes.new("ShaderNodeSeparateColor")
                    tnt.links.new(leaf, rgb.inputs[0])
                    greenness = tnt.nodes.new("ShaderNodeMapRange")  # (g - r) / g: 0 for bark, ~0.3+ for leaves
                    greenness.interpolation_type = "SMOOTHSTEP"
                    greenness.inputs["From Min"].default_value, greenness.inputs["From Max"].default_value = 0.02, 0.15
                    tnt.links.new(math_node(tnt, "DIVIDE", math_node(tnt, "SUBTRACT", rgb.outputs[1], rgb.outputs[0]), math_node(tnt, "MAXIMUM", rgb.outputs[1], 1e-4)), greenness.inputs["Value"])
                    if named == "leaves":  # all leaf: no guessing by colour (autumn ginkgo is yellow)
                        greenness.inputs["To Min"].default_value = greenness.inputs["To Max"].default_value = 1.0
                    # The leaf textures are very dark (median luminance 0.03-0.05 linear, measured) and the game's
                    # shrine-forest tint takes another third off: Meiji Jingu came out black. So: the darkest
                    # texels lifted towards --leaf-floor (at most x3), a gain, the tint applied as tint^gamma
                    # (gentler), a little more saturation, and a cap so no leaf turns neon.
                    TM = lambda op, a, b=None, c=None: math_node(tnt, op, a, b, c)
                    dot = tnt.nodes.new("ShaderNodeVectorMath")
                    dot.operation = "DOT_PRODUCT"
                    tnt.links.new(leaf, dot.inputs[0])
                    dot.inputs[1].default_value = (0.2126, 0.7152, 0.0722)
                    lift = TM("MINIMUM", TM("MAXIMUM", TM("DIVIDE", args.leaf_floor, TM("MAXIMUM", dot.outputs["Value"], 1e-4)), 1.0), 3.0)
                    lifted = tnt.nodes.new("ShaderNodeVectorMath")
                    lifted.operation = "SCALE"
                    tnt.links.new(leaf, lifted.inputs[0])
                    tnt.links.new(TM("MULTIPLY", lift, args.leaf_gain), lifted.inputs["Scale"])
                    soft_tint = tnt.nodes.new("ShaderNodeVectorMath")
                    soft_tint.operation = "POWER"
                    tnt.links.new(tint.outputs["Color"], soft_tint.inputs[0])
                    soft_tint.inputs[1].default_value = (args.leaf_tint_gamma,) * 3
                    green = mix_colour(tnt, 1.0, lifted.outputs[0], soft_tint.outputs[0], "MULTIPLY")
                    hs = tnt.nodes.new("ShaderNodeHueSaturation")
                    hs.inputs["Saturation"].default_value = args.leaf_saturation
                    tnt.links.new(green, hs.inputs["Color"])
                    cap = tnt.nodes.new("ShaderNodeVectorMath")
                    cap.operation = "MINIMUM"
                    tnt.links.new(hs.outputs["Color"], cap.inputs[0])
                    cap.inputs[1].default_value = (0.45, 0.5, 0.35)
                    leaf_col = mix_colour(tnt, greenness.outputs["Result"], leaf, cap.outputs[0])
                    tnt.links.new(leaf_col, base)
                    if args.leaf_translucency > 0:
                        # light through the leaves: a backlit crown glows yellow-green (cheap SSS stand-in)
                        out = next(n for n in tnt.nodes if n.type == "OUTPUT_MATERIAL")
                        through = tnt.nodes.new("ShaderNodeBsdfTranslucent")
                        tnt.links.new(mix_colour(tnt, 1.0, leaf_col, (1.1, 1.25, 0.6), "MULTIPLY"), through.inputs["Color"])
                        both = tnt.nodes.new("ShaderNodeMixShader")
                        share = TM("MULTIPLY", greenness.outputs["Result"], args.leaf_translucency)
                        alpha = bsdf.inputs["Alpha"].links[0].from_socket if bsdf.inputs["Alpha"].is_linked else None
                        if alpha is not None:  # (a cut-out leaf card: the light comes through the leaf, not the hole)
                            share = TM("MULTIPLY", share, alpha)
                        tnt.links.new(share, both.inputs[0])
                        tnt.links.new(bsdf.outputs[0], both.inputs[1])
                        tnt.links.new(through.outputs[0], both.inputs[2])
                        tnt.links.new(both.outputs[0], out.inputs["Surface"])
                if args.night > 0 and tex:  # or the crowns are black holes against the lit street
                    mat.node_tree.links.new(mix_colour(mat.node_tree, 1.0, tex.outputs["Color"], (1.0, 0.82, 0.6), "MULTIPLY"), bsdf.inputs["Emission Color"])
                    bsdf.inputs["Emission Strength"].default_value = TREE_FILL * args.night

        pick = inst[:, 3] == index
        mine = inst[pick]
        mesh = bpy.data.meshes.new("trees " + sp["id"])
        pts = np.zeros((len(mine), 3))
        pts[:, 0], pts[:, 1] = mine[:, 0], -mine[:, 1]  # game (x, z) -> Blender (x, -z)
        mesh.vertices.add(len(mine))
        mesh.vertices.foreach_set("co", pts.ravel())
        mesh.attributes.new("tree_size", "FLOAT", "POINT").data.foreach_set("value", mine[:, 2])
        mesh.attributes.new("tree_turn", "FLOAT", "POINT").data.foreach_set("value", mine[:, 4])
        mesh.attributes.new("tree_tint", "FLOAT_VECTOR", "POINT").data.foreach_set("vector", tints[pick].ravel())
        holder = bpy.data.objects.new("trees " + sp["id"], mesh)
        scene.collection.objects.link(holder)
        mod = holder.modifiers.new("scatter", "NODES")
        mod.node_group = group
        set_modifier_input(mod, group, "Tree", tree)
        total += len(mine)
    log("trees scattered:", total)


if not args.no_trees:
    scatter_trees()

# ------------------------------------------------------------------ instancing helpers
def points_mesh(name, positions, floats=None, ints=None, colours=None, vectors=None):
    """A mesh of loose vertices carrying per-point attributes, for a geometry-nodes scatter to read."""
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(positions))
    mesh.vertices.foreach_set("co", np.asarray(positions, dtype=np.float64).ravel())
    for key, values in (floats or {}).items():
        mesh.attributes.new(key, "FLOAT", "POINT").data.foreach_set("value", np.asarray(values, dtype=np.float64))
    for key, values in (ints or {}).items():
        mesh.attributes.new(key, "INT", "POINT").data.foreach_set("value", np.asarray(values, dtype=np.int32))
    for key, values in (colours or {}).items():
        rgba = np.ones((len(positions), 4))
        rgba[:, :3] = values
        mesh.attributes.new(key, "FLOAT_COLOR", "POINT").data.foreach_set("color", rgba.ravel())
    for key, values in (vectors or {}).items():
        mesh.attributes.new(key, "FLOAT_VECTOR", "POINT").data.foreach_set("vector", np.asarray(values, dtype=np.float64).ravel())
    return mesh


def point_cloud(name, positions, **attributes):
    obj = bpy.data.objects.new(name, points_mesh(name, positions, **attributes))
    scene.collection.objects.link(obj)
    return obj


def refill(holders, mesh):
    """Give these objects (which share one point mesh) a new one, and throw the old one away."""
    old = holders[0].data
    for h in holders:
        h.data = mesh
    bpy.data.meshes.remove(old)


def pick_scatter_group(name):
    """Geometry nodes: on each point put the child of a collection chosen by the point's integer
    attribute "kind", turned by its "pitch" and "turn" (radians) and sized by "size". Point attributes
    such as "tint" carry over to the instances, where materials can read them."""
    group = bpy.data.node_groups.new(name, "GeometryNodeTree")
    group.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    group.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group.interface.new_socket(name="Models", in_out="INPUT", socket_type="NodeSocketCollection")
    n, L = group.nodes, group.links.new
    gin, gout = n.new("NodeGroupInput"), n.new("NodeGroupOutput")
    models = n.new("GeometryNodeCollectionInfo")
    models.inputs["Separate Children"].default_value = True
    models.inputs["Reset Children"].default_value = True
    place = n.new("GeometryNodeInstanceOnPoints")
    place.inputs["Pick Instance"].default_value = True

    def named(key, kind):
        node = n.new("GeometryNodeInputNamedAttribute")
        node.data_type = kind
        node.inputs["Name"].default_value = key
        return node.outputs["Attribute"]

    euler, rot = n.new("ShaderNodeCombineXYZ"), n.new("FunctionNodeEulerToRotation")
    L(gin.outputs["Geometry"], place.inputs["Points"])
    L(gin.outputs["Models"], models.inputs["Collection"])
    L(models.outputs["Instances"], place.inputs["Instance"])
    L(named("kind", "INT"), place.inputs["Instance Index"])
    L(named("pitch", "FLOAT"), euler.inputs["X"])
    L(named("turn", "FLOAT"), euler.inputs["Z"])
    L(euler.outputs["Vector"], rot.inputs["Euler"])
    L(rot.outputs["Rotation"], place.inputs["Rotation"])
    L(named("size", "FLOAT"), place.inputs["Scale"])
    L(place.outputs["Instances"], gout.inputs["Geometry"])
    return group


def attach_scatter(holder, group, collection):
    mod = holder.modifiers.new("scatter", "NODES")
    mod.node_group = group
    set_modifier_input(mod, group, "Models", collection)


def joined_mesh(path):
    """Import a model and return it as one mesh object with its transforms applied."""
    parts = [o for o in import_glb(path) if o.type == "MESH"]
    for o in parts:
        o.data.transform(o.matrix_world)
        o.matrix_world = Matrix.Identity(4)
    bpy.context.view_layer.objects.active = parts[0]
    for o in bpy.data.objects:
        o.select_set(o in parts)
    if len(parts) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    for c in obj.users_collection:
        c.objects.unlink(obj)
    return obj


# ------------------------------------------------------------------ cars
def load_cars():
    """One object per car type, in a collection whose (alphabetical) order is the type index.
    Each is fitted the way the game fits it, and ends up nose along +y, wheels on z = 0."""
    library = bpy.data.collections.new("car types")
    to_game = GAME_TO_BLENDER.inverted()
    for index, tp in enumerate(data["cars"]["types"]):
        # the game draws lightened copies; a path tracer can afford the originals they were made from
        light = os.path.join(args.root, "models", tp["file"])
        full = os.path.join(os.path.dirname(light), "raw", os.path.basename(light))
        car = joined_mesh(full if os.path.exists(full) and not args.game_models else light)
        car.name = "car %02d %s" % (index, tp["id"])
        co = np.empty(len(car.data.vertices) * 3)
        car.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        gx, gy, gz = co[:, 0], co[:, 2], -co[:, 1]  # back to the game's axes
        turn = (math.pi / 2 if np.ptp(gx) > np.ptp(gz) else 0.0) + (math.pi if tp["flip"] else 0.0)
        c, s_ = math.cos(turn), math.sin(turn)
        rx, rz = gx * c + gz * s_, -gx * s_ + gz * c
        length, width = np.ptp(rz), np.ptp(rx)
        k = min(tp["len"] / length, tp["w"] * 1.06 / width)
        stretch = min(tp["len"] / (length * k), 1.12)
        fit = Matrix.Diagonal((k, k, k * stretch, 1)) @ Matrix.Translation((-(rx.min() + rx.max()) / 2, -gy.min(), -(rz.min() + rz.max()) / 2)) @ Matrix.Rotation(turn, 4, "Y")
        car.data.transform(GAME_TO_BLENDER @ fit @ to_game)
        library.objects.link(car)
        for mat in car.data.materials:
            bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat and mat.node_tree else None
            if not bsdf:
                continue
            bsdf.inputs["Roughness"].default_value = 0.3
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Coat Weight"].default_value = 0.4
            links = bsdf.inputs["Base Color"].links
            if links and not tp.get("ownColour"):  # body colour = the model's texture times this car's paint
                nt = mat.node_tree
                paint = nt.nodes.new("ShaderNodeAttribute")
                paint.attribute_type, paint.attribute_name = "INSTANCER", "tint"
                nt.links.new(mix_colour(nt, 1.0, links[0].from_socket, paint.outputs["Color"], "MULTIPLY"), bsdf.inputs["Base Color"])
    return library


CAR_LIBRARY = CAR_GROUP = None
if data.get("cars", {}).get("types"):
    CAR_LIBRARY, CAR_GROUP = load_cars(), pick_scatter_group("car scatter")
    p = np.array(data["cars"]["parked"], dtype=np.float64).reshape(-1, 7)
    zeros = np.zeros(len(p))
    # game (x, z) -> Blender (x, -z); a heading clockwise from north is a turn of -heading about Blender's z
    holder = point_cloud("parked cars", np.stack([p[:, 0], -p[:, 1], zeros + ROAD_LEVEL], axis=1), floats={"turn": -p[:, 2], "pitch": zeros, "size": zeros + 1}, ints={"kind": p[:, 3]}, colours={"tint": p[:, 4:7] ** 2.2})
    attach_scatter(holder, CAR_GROUP, CAR_LIBRARY)
    log("parked cars:", len(p))

# ------------------------------------------------------------------ traffic (a shot's moving cars)
def car_lights():
    """Head and tail lamps for each car type, in the same order as the car library."""
    library = bpy.data.collections.new("car lights")
    lamps = []
    for label, colour, strength in (("head", (1.0, 0.9, 0.74), HEADLIGHT), ("tail", (1.0, 0.04, 0.02), 160.0)):
        mat, nt, bsdf = new_material("car lamp " + label)
        bsdf.inputs["Base Color"].default_value = (0, 0, 0, 1)
        bsdf.inputs["Emission Color"].default_value = (*colour, 1)
        bsdf.inputs["Emission Strength"].default_value = strength * args.night
        if label == "head":  # seen directly, a lamp at full strength floods the lens; it still lights the road in full
            path = nt.nodes.new("ShaderNodeLightPath")
            nt.links.new(mix_float(nt, path.outputs["Is Camera Ray"], strength * args.night, HEADLIGHT_SEEN * args.night), bsdf.inputs["Emission Strength"])
        lamps.append(mat)
    for car in sorted(CAR_LIBRARY.objects, key=lambda o: o.name):
        co = np.empty(len(car.data.vertices) * 3)
        car.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        half, y0, y1 = np.ptp(co[:, 0]) / 2, co[:, 1].min(), co[:, 1].max()
        z = min(max(co[:, 2].max() * 0.36, 0.55), 1.0)
        verts, faces = [], []
        for y, face_y in ((y1 + 0.03, 1), (y0 - 0.03, -1)):
            for side in (-1, 1):
                x = side * half * 0.66
                n = len(verts)
                lean = 0.05 * face_y  # the top edge sits further out, so the lamp looks a little down at the road
                verts += [(x - 0.13, y, z - 0.065), (x + 0.13, y, z - 0.065), (x + 0.13, y + lean, z + 0.065), (x - 0.13, y + lean, z + 0.065)]
                faces.append((n, n + 1, n + 2, n + 3) if face_y < 0 else (n + 3, n + 2, n + 1, n))
        mesh = bpy.data.meshes.new(car.name + " lamps")
        mesh.from_pydata(verts, [], faces)
        mesh.materials.append(lamps[0])
        mesh.materials.append(lamps[1])
        mesh.polygons.foreach_set("material_index", [0, 0, 1, 1])
        library.objects.link(bpy.data.objects.new(car.name + " lamps", mesh))
    return library


TRAFFIC = []  # the objects whose points are the moving cars of the current frame
if SHOT and CAR_LIBRARY:
    type_ids = [t["id"] for t in data["cars"]["types"]]
    CAR_INDEX = np.array([type_ids.index(n) if n in type_ids else 0 for n in SHOT["carTypes"]] or [0])
    empty = points_mesh("traffic", np.zeros((0, 3)))
    TRAFFIC.append(bpy.data.objects.new("traffic", empty))
    attach_scatter(TRAFFIC[0], CAR_GROUP, CAR_LIBRARY)
    if args.night > 0.3:
        TRAFFIC.append(bpy.data.objects.new("traffic lamps", empty))
        attach_scatter(TRAFFIC[1], pick_scatter_group("car lamp scatter"), car_lights())
    for o in TRAFFIC:
        scene.collection.objects.link(o)


# ------------------------------------------------------------------ trains (src/trains.js, baked per frame)
TRAINS, TRAIN_STRIPES = None, np.zeros((1, 3))
_trains = (data.get("street") or {}).get("trains") or {}
_train_file = os.path.join(args.root, _trains.get("file", "trains.glb"))
if SHOT and args.trains and _trains and os.path.exists(_train_file) and any(f.get("trains") for f in SHOT["frame"]):
    _before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=_train_file)
    _new = [o for o in bpy.data.objects if o not in _before and o.type == "MESH"]
    train_library = bpy.data.collections.new("train kinds")
    for index, kind in enumerate(_trains.get("kinds", [])):
        o = next((x for x in _new if x.name.split(".")[0] == kind or x.data.name.split(".")[0] == kind), None)
        if o is None:
            log("trains: no %s in %s: an empty stand-in" % (kind, _train_file))
            o = bpy.data.objects.new(kind, bpy.data.meshes.new(kind))
        else:
            o.data.transform(o.matrix_world)
            o.matrix_world = Matrix.Identity(4)
            for c in list(o.users_collection):
                c.objects.unlink(o)
            blender_street.train_material(o)
        o.name = "train %02d %s" % (index, kind)  # (the scatter picks children in name order)
        train_library.objects.link(o)
    TRAIN_STRIPES = np.array([lin3(r.get("stripe", [0.5, 0.5, 0.5])) for r in _trains.get("routes", [])] or [(0.5, 0.5, 0.5)])
    TRAINS = bpy.data.objects.new("trains", points_mesh("trains", np.zeros((0, 3))))
    scene.collection.objects.link(TRAINS)
    attach_scatter(TRAINS, pick_scatter_group("train scatter"), train_library)
    log("trains: up to %d cars in a frame, %d routes" % (max(len(f.get("trains") or []) // 7 for f in SHOT["frame"]), len(TRAIN_STRIPES)))


def place_trains(values):
    """x, y, z, yaw, pitch, kind, route per car (tools/bake-shots.mjs). The templates face +z (game) = -y
    (Blender): a turn of +yaw about z points them along (sin yaw, cos yaw) in the game's (x, z); the nose
    rises with -pitch about x (applied first)."""
    t = np.array(values, dtype=np.float64).reshape(-1, 7)
    refill([TRAINS], points_mesh("trains", np.stack([t[:, 0], -t[:, 2], t[:, 1]], axis=1),
                                 floats={"turn": t[:, 3], "pitch": -t[:, 4], "size": np.ones(len(t))},
                                 ints={"kind": t[:, 5].astype(int)},
                                 colours={"tint": TRAIN_STRIPES[t[:, 6].astype(int) % len(TRAIN_STRIPES)]}))


def place_traffic(values):
    c = np.array(values, dtype=np.float64).reshape(-1, 9)  # x, y, z, heading, pitch, type, r, g, b
    refill(TRAFFIC, points_mesh("traffic", np.stack([c[:, 0], -c[:, 2], c[:, 1] + ROAD_LEVEL], axis=1), floats={"turn": -c[:, 3], "pitch": c[:, 4], "size": np.ones(len(c))}, ints={"kind": CAR_INDEX[c[:, 5].astype(int)]}, colours={"tint": c[:, 6:9] ** 2.2}))


# ------------------------------------------------------------------ passers-by (a shot's people)
IDLE_POSES, WALK_POSES = 64, 48


def load_people(kinds):
    """A library of posed bodies. For each kind of passer-by: IDLE_POSES steps through its idle clip, then
    WALK_POSES through its walk cycle, each fitted the way the game fits them (1.75 m tall, standing
    over its own hips, facing +y). The collection's order is kind, then clip, then pose."""
    library = bpy.data.collections.new("people poses")
    manifest = json.load(open(os.path.join(args.root, "models", "people", "manifest.json")))
    clips = []
    for index, kind in enumerate(kinds):
        known = set(bpy.data.actions)
        objs = import_glb(os.path.join(args.root, "models", "people", manifest[kind]["base"]))
        arm = next(o for o in objs if o.type == "ARMATURE")
        # (the importer also makes a small sphere to draw bones with; the body is the mesh the skeleton moves)
        body = next(o for o in objs if o.type == "MESH" and any(m.type == "ARMATURE" for m in o.modifiers))
        actions = [a for a in bpy.data.actions if a not in known]
        hips = next((b.name for b in arm.pose.bones if re.search("hip|pelvis", b.name, re.I)), arm.pose.bones[0].name)
        for mat in body.data.materials:
            bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat and mat.node_tree else None
            if bsdf:
                bsdf.inputs["Roughness"].default_value = 0.8
                bsdf.inputs["Metallic"].default_value = 0.0
        anim = arm.animation_data
        for track in anim.nla_tracks:
            track.mute = True
        fit, entry = None, {}
        for clip, count in (("idle", IDLE_POSES), ("walk", WALK_POSES)):
            action = next((a for a in actions if clip in a.name.lower()), actions[0])
            anim.action = action
            if getattr(action, "slots", None):
                anim.action_slot = action.slots[0]
            f0, f1 = action.frame_range
            foot_y, foot = [], None
            for k in range(count):
                t = f0 + (f1 - f0) * k / count
                scene.frame_set(int(t), subframe=t - int(t))
                dg = bpy.context.evaluated_depsgraph_get()
                posed, rig = body.evaluated_get(dg), arm.evaluated_get(dg)
                mesh = bpy.data.meshes.new_from_object(posed, preserve_all_data_layers=True, depsgraph=dg)
                mesh.transform(posed.matrix_world)
                co = np.empty(len(mesh.vertices) * 3)
                mesh.vertices.foreach_get("co", co)
                co = co.reshape(-1, 3)
                if fit is None:
                    fit = (co[:, 2].min(), 1.75 / max(np.ptp(co[:, 2]), 1e-3))
                z0, size = fit
                h = rig.matrix_world @ rig.pose.bones[hips].head
                # imported characters face -y; a half turn about z faces them north, as heading 0 wants
                mesh.transform(Matrix.Diagonal((-size, -size, size, 1)) @ Matrix.Translation((-h.x, -h.y, -z0)))
                if foot is None:
                    foot = int(co[:, 2].argmin())
                foot_y.append(-(co[foot, 1] - h.y) * size)
                library.objects.link(bpy.data.objects.new("p%02d %s %03d" % (index, clip, k), mesh))
            # how far one loop of the clip carries someone, measured from a foot exactly as the game does
            y = np.array(foot_y)
            step = np.roll(y, -1) - y
            sign = np.sign(step)[np.abs(step) >= 0.004 * 40 / count]
            turns = int((sign[1:] != sign[:-1]).sum())
            entry[clip] = {"seconds": (f1 - f0) / scene.render.fps, "metres": max(1.0, turns * np.ptp(y))}
        clips.append(entry)
        for o in objs:
            bpy.data.objects.remove(o)
    return library, clips


PEOPLE = None
if SHOT and SHOT.get("peopleKinds") and not args.no_people and any(f["people"] for f in SHOT["frame"]):
    PEOPLE_LIBRARY, PEOPLE_CLIPS = load_people(SHOT["peopleKinds"])
    PEOPLE = bpy.data.objects.new("people", points_mesh("people", np.zeros((0, 3))))
    scene.collection.objects.link(PEOPLE)
    attach_scatter(PEOPLE, pick_scatter_group("people scatter"), PEOPLE_LIBRARY)
    log("people posed:", ", ".join("%s (walk loop %.2f m)" % (k, c["walk"]["metres"]) for k, c in zip(SHOT["peopleKinds"], PEOPLE_CLIPS)))


def place_people(values, seconds):
    """The same choice of clip and moment as the game's people.js makes."""
    p = np.array(values, dtype=np.float64).reshape(-1, 9)  # x, y, z, heading, kind, phase, speed, scale, tilt
    kind = p[:, 4].astype(int) % len(PEOPLE_CLIPS)
    down = p[:, 8] > 0
    still = (p[:, 6] < 0.25) | down
    walked = p[:, 5] / (2 * math.pi) * 1.4  # the phase turns once per 1.4 m walked
    at = np.where(still, seconds / np.array([c["idle"]["seconds"] for c in PEOPLE_CLIPS])[kind] + p[:, 0] * 0.37, walked / np.array([c["walk"]["metres"] for c in PEOPLE_CLIPS])[kind])
    at -= np.floor(at)
    pose = np.where(still, np.floor(at * IDLE_POSES), IDLE_POSES + np.floor(at * WALK_POSES))
    refill([PEOPLE], points_mesh("people", np.stack([p[:, 0], -p[:, 2], p[:, 1] + FOOT_LEVEL + np.where(down, p[:, 8] * 0.13, 0)], axis=1), floats={"turn": -p[:, 3], "pitch": p[:, 8] * math.pi / 2, "size": np.where(p[:, 7] > 0, p[:, 7], 1.0)}, ints={"kind": kind * (IDLE_POSES + WALK_POSES) + pose}))


# ------------------------------------------------------------------ the light show's balls of light in flight
ORBS = None
if SHOT and any(f.get("orbs") for f in SHOT["frame"]):
    import bmesh
    orb_mesh = bpy.data.meshes.new("orb")
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.4)
    bm.to_mesh(orb_mesh)
    bm.free()
    omat, ont, obsdf = new_material("lamp glow orb")
    obsdf.inputs["Base Color"].default_value = (0, 0, 0, 1)
    obsdf.inputs["Emission Color"].default_value = (0.75, 0.92, 1.0, 1)
    obsdf.inputs["Emission Strength"].default_value = 400.0
    orb_mesh.materials.append(omat)
    orb_lib = bpy.data.collections.new("orb")
    orb_lib.objects.link(bpy.data.objects.new("orb", orb_mesh))
    ORBS = bpy.data.objects.new("orbs", points_mesh("orbs", np.zeros((0, 3))))
    scene.collection.objects.link(ORBS)
    attach_scatter(ORBS, pick_scatter_group("orb scatter"), orb_lib)


def place_orbs(values):
    o = np.array(values, dtype=np.float64).reshape(-1, 3)
    zeros = np.zeros(len(o))
    refill([ORBS], points_mesh("orbs", np.stack([o[:, 0], -o[:, 2], o[:, 1]], axis=1), floats={"turn": zeros, "pitch": zeros, "size": zeros + 1}, ints={"kind": zeros}))


# ------------------------------------------------------------------ the light show's lasers and drones
# Where they are is worked out by src/showfx.js and written into each frame by tools/bake-shots.mjs:
# "beams": 11 numbers a beam (start x, y, z; direction x, y, z; colour r, g, b; strength; length), "drones": x, y, z each.
BEAM_GLOW, DRONE_GLOW = 3.2, 32.0  # how bright a beam and a drone look (a beam much over 4 burns out to white)
BEAM_RADIUS, DRONE_RADIUS, DRONE_FAR = 1.8, 2.6, 1000.0  # as in src/lightshow.js


def seen_only(nt, strength):
    """`strength` (a number or a socket) for the camera's own rays, nothing for the rest: light to look at
    that lights nothing, so hundreds of thin lamps add no noise to the streets below."""
    path = nt.nodes.new("ShaderNodeLightPath")
    return math_node(nt, "MULTIPLY", path.outputs["Is Camera Ray"], strength)


BEAMS = DRONES = None
if SHOT and any(f.get("beams") for f in SHOT["frame"]):
    # a beam: a thin tube along +z, one unit long (stretched to its length), its glow fading towards the far end;
    # it is light and nothing else, so what stands behind it shows through
    sides = 8
    ring = [(BEAM_RADIUS * math.cos(a * 2 * math.pi / sides), BEAM_RADIUS * math.sin(a * 2 * math.pi / sides)) for a in range(sides)]
    tube = bpy.data.meshes.new("beam")
    tube.from_pydata([(x, y, z) for z in (0.0, 1.0) for x, y in ring], [], [(i, (i + 1) % sides, sides + (i + 1) % sides, sides + i) for i in range(sides)])
    along_uv = tube.uv_layers.new(name="UVMap")
    for loop in tube.loops:
        along_uv.data[loop.index].uv = (0.0, tube.vertices[loop.vertex_index].co.z)
    bmat = bpy.data.materials.new("laser beam")
    bnt = use_nodes(bmat)
    bnt.nodes.clear()
    bout, glow, clear, both = (bnt.nodes.new(k) for k in ("ShaderNodeOutputMaterial", "ShaderNodeEmission", "ShaderNodeBsdfTransparent", "ShaderNodeAddShader"))
    tint = bnt.nodes.new("ShaderNodeAttribute")
    tint.attribute_type, tint.attribute_name = "INSTANCER", "tint"
    _, along = uv_pair(bnt, "UVMap")  # (uv_pair gives 1 - v: 1 at the beam's foot, 0 at its far end)
    bnt.links.new(tint.outputs["Color"], glow.inputs["Color"])
    bnt.links.new(seen_only(bnt, math_node(bnt, "MULTIPLY", math_node(bnt, "POWER", along, 1.2), BEAM_GLOW)), glow.inputs["Strength"])
    bnt.links.new(glow.outputs[0], both.inputs[0])
    bnt.links.new(clear.outputs[0], both.inputs[1])
    bnt.links.new(both.outputs[0], bout.inputs["Surface"])
    tube.materials.append(bmat)
    beam_source = bpy.data.objects.new("beam", tube)  # not linked to the scene: only instanced

    # on each point one tube, turned to point along the point's "dir" and stretched to its "length"
    bgroup = bpy.data.node_groups.new("beam scatter", "GeometryNodeTree")
    bgroup.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    bgroup.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    bgroup.interface.new_socket(name="Beam", in_out="INPUT", socket_type="NodeSocketObject")
    bn, BL = bgroup.nodes, bgroup.links.new
    gin, gout, info, place = (bn.new(k) for k in ("NodeGroupInput", "NodeGroupOutput", "GeometryNodeObjectInfo", "GeometryNodeInstanceOnPoints"))
    info.inputs["As Instance"].default_value = True
    aim, length = bn.new("GeometryNodeInputNamedAttribute"), bn.new("GeometryNodeInputNamedAttribute")
    aim.data_type, length.data_type = "FLOAT_VECTOR", "FLOAT"
    aim.inputs["Name"].default_value, length.inputs["Name"].default_value = "dir", "length"
    align, stretch = bn.new("FunctionNodeAlignRotationToVector"), bn.new("ShaderNodeCombineXYZ")
    align.axis = "Z"
    stretch.inputs["X"].default_value = stretch.inputs["Y"].default_value = 1.0
    BL(gin.outputs["Geometry"], place.inputs["Points"])
    BL(gin.outputs["Beam"], info.inputs["Object"])
    BL(info.outputs["Geometry"], place.inputs["Instance"])
    BL(aim.outputs["Attribute"], align.inputs["Vector"])
    BL(align.outputs["Rotation"], place.inputs["Rotation"])
    BL(length.outputs["Attribute"], stretch.inputs["Z"])
    BL(stretch.outputs["Vector"], place.inputs["Scale"])
    BL(place.outputs["Instances"], gout.inputs["Geometry"])
    BEAMS = bpy.data.objects.new("beams", points_mesh("beams", np.zeros((0, 3))))
    scene.collection.objects.link(BEAMS)
    bmod = BEAMS.modifiers.new("scatter", "NODES")
    bmod.node_group = bgroup
    set_modifier_input(bmod, bgroup, "Beam", beam_source)
    log("laser beams: up to %d in a frame" % max(len(f.get("beams") or []) // 11 for f in SHOT["frame"]))

if SHOT and any(f.get("drones") for f in SHOT["frame"]):
    import bmesh
    drone_mesh = bpy.data.meshes.new("drone")
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=DRONE_RADIUS)
    bm.to_mesh(drone_mesh)
    bm.free()
    dmat, dnt, dbsdf = new_material("drone light")
    dbsdf.inputs["Base Color"].default_value = (0, 0, 0, 1)
    dbsdf.inputs["Emission Color"].default_value = (0.78, 0.9, 1.0, 1)
    dnt.links.new(seen_only(dnt, DRONE_GLOW), dbsdf.inputs["Emission Strength"])
    drone_mesh.materials.append(dmat)
    drone_lib = bpy.data.collections.new("drone")
    drone_lib.objects.link(bpy.data.objects.new("drone", drone_mesh))
    DRONES = bpy.data.objects.new("drones", points_mesh("drones", np.zeros((0, 3))))
    scene.collection.objects.link(DRONES)
    attach_scatter(DRONES, pick_scatter_group("drone scatter"), drone_lib)
    log("drones: up to %d in a frame" % max(len(f.get("drones") or []) // 3 for f in SHOT["frame"]))


# ------------------------------------------------------------------ fireworks (src/fireworks.js, baked per frame)
# frame["fireworks"] = {n, p, c, s} base64 (tools/bake-shots.mjs packFireworks): p Int16 x, y, z x 0.2 m; c Uint8
# r, g, b with colour x brightness = (b / 255)^2 x 8 (display-referred, 1 = white); s Uint8 radius = (b / 255)^2 x 200 m.
# frame["fwLights"] = [[x, y, z, reach, r, g, b], ...] (at most 8): the bursts lighting the city.
# Each point is a soft glowing ball for the camera only (additive like the game's sprites: it lights nothing,
# no noise); up to 8 real point lights carry the bursts' light onto the buildings.
FIREWORKS, FW_LIGHTS = None, []
FW_PIXEL = math.radians((SHOT or {}).get("frame", [{}])[0].get("cam", {}).get("fov", 50) if SHOT else 50) / max(args.height, 1)
if SHOT and any(f.get("fireworks") for f in SHOT["frame"]):
    import base64
    import bmesh
    fw_mesh = bpy.data.meshes.new("firework star")
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0)
    bm.to_mesh(fw_mesh)
    bm.free()
    fw_mesh.polygons.foreach_set("use_smooth", np.ones(len(fw_mesh.polygons), dtype=bool))
    fmat = bpy.data.materials.new("lamp glow firework")  # ("lamp glow": the air leaves it alone)
    fnt = use_nodes(fmat)
    fnt.nodes.clear()
    fout, fem, fclear, fadd = (fnt.nodes.new(k) for k in ("ShaderNodeOutputMaterial", "ShaderNodeEmission", "ShaderNodeBsdfTransparent", "ShaderNodeAddShader"))
    ftint = fnt.nodes.new("ShaderNodeAttribute")
    ftint.attribute_type, ftint.attribute_name = "INSTANCER", "tint"
    fnt.links.new(ftint.outputs["Color"], fem.inputs["Color"])
    # a soft ball: brightest where it faces the lens, nothing at its rim
    facing = fnt.nodes.new("ShaderNodeLayerWeight")
    facing.inputs["Blend"].default_value = 0.5
    soft = math_node(fnt, "POWER", math_node(fnt, "SUBTRACT", 1.0, facing.outputs["Facing"]), 1.6)
    fnt.links.new(seen_only(fnt, math_node(fnt, "MULTIPLY", soft, args.firework_glow)), fem.inputs["Strength"])
    fnt.links.new(fem.outputs[0], fadd.inputs[0])
    fnt.links.new(fclear.outputs[0], fadd.inputs[1])
    fnt.links.new(fadd.outputs[0], fout.inputs["Surface"])
    fmat.cycles.emission_sampling = "NONE"
    fw_mesh.materials.append(fmat)
    fw_lib = bpy.data.collections.new("firework star")
    fw_lib.objects.link(bpy.data.objects.new("firework star", fw_mesh))
    FIREWORKS = bpy.data.objects.new("fireworks", points_mesh("fireworks", np.zeros((0, 3))))
    scene.collection.objects.link(FIREWORKS)
    # each star a capsule along its motion: on each point the ball, turned so its z runs along "dir" and
    # scaled (size, size, size x stretch)
    fgroup = bpy.data.node_groups.new("firework streaks", "GeometryNodeTree")
    fgroup.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    fgroup.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    fgroup.interface.new_socket(name="Star", in_out="INPUT", socket_type="NodeSocketObject")
    fn, FL = fgroup.nodes, fgroup.links.new
    fgin, fgout, finfo, fplace = (fn.new(k) for k in ("NodeGroupInput", "NodeGroupOutput", "GeometryNodeObjectInfo", "GeometryNodeInstanceOnPoints"))
    finfo.inputs["As Instance"].default_value = True

    def fattr(key, kind):
        node = fn.new("GeometryNodeInputNamedAttribute")
        node.data_type = kind
        node.inputs["Name"].default_value = key
        return node.outputs["Attribute"]

    falign = fn.new("FunctionNodeAlignRotationToVector")
    falign.axis = "Z"
    fscale = fn.new("ShaderNodeVectorMath")
    fscale.operation = "MULTIPLY"
    fxyz = fn.new("ShaderNodeCombineXYZ")
    fxyz.inputs["X"].default_value = fxyz.inputs["Y"].default_value = 1.0
    FL(fattr("stretch", "FLOAT"), fxyz.inputs["Z"])
    fsize = fn.new("ShaderNodeCombineXYZ")
    for k in ("X", "Y", "Z"):
        FL(fattr("size", "FLOAT"), fsize.inputs[k])
    FL(fsize.outputs[0], fscale.inputs[0])
    FL(fxyz.outputs[0], fscale.inputs[1])
    FL(fgin.outputs["Geometry"], fplace.inputs["Points"])
    FL(fgin.outputs["Star"], finfo.inputs["Object"])
    FL(finfo.outputs["Geometry"], fplace.inputs["Instance"])
    FL(fattr("dir", "FLOAT_VECTOR"), falign.inputs["Vector"])
    FL(falign.outputs["Rotation"], fplace.inputs["Rotation"])
    FL(fscale.outputs["Vector"], fplace.inputs["Scale"])
    FL(fplace.outputs["Instances"], fgout.inputs["Geometry"])
    fstar = bpy.data.objects.new("firework star", fw_mesh)  # (not linked to the scene: only instanced)
    fmod = FIREWORKS.modifiers.new("scatter", "NODES")
    fmod.node_group = fgroup
    set_modifier_input(fmod, fgroup, "Star", fstar)
    if args.firework_light > 0:
        for k in range(8):
            ld = bpy.data.lights.new("firework light %d" % k, "POINT")
            ld.energy, ld.shadow_soft_size = 0.0, 4.0
            lo = bpy.data.objects.new("firework light %d" % k, ld)
            scene.collection.objects.link(lo)
            FW_LIGHTS.append(lo)
    log("fireworks: up to %d points in a frame" % max((f.get("fireworks") or {}).get("n", 0) for f in SHOT["frame"]))


def decode_fireworks(fw):
    """(positions in Blender axes, colour x brightness, radius m) of a baked frame's firework points."""
    n = int((fw or {}).get("n", 0))
    if not n:
        return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0)
    p = np.frombuffer(base64.b64decode(fw["p"]), dtype="<i2").astype(np.float64).reshape(-1, 3)[:n] * 0.2
    c = np.frombuffer(base64.b64decode(fw["c"]), dtype=np.uint8).astype(np.float64).reshape(-1, 3)[:n]
    s = np.frombuffer(base64.b64decode(fw["s"]), dtype=np.uint8).astype(np.float64)[:n]
    return np.stack([p[:, 0], -p[:, 2], p[:, 1]], axis=1), (c / 255.0) ** 2 * 8.0, (s / 255.0) ** 2 * 200.0


def place_fireworks(fw, lights, before=None, eye=None):
    """This frame's stars as streaks: each point's motion is guessed from the nearest point of the frame
    before (the bake has no velocities, and the points are not in a fixed order); a star moves at most
    about 150 m/s. Streak length = speed x --firework-streak seconds. Distant stars are kept at least
    about a pixel and a half wide, or they fall between pixels and read as a dot pattern."""
    p, colour, radius = decode_fireworks(fw)
    n = len(p)
    if n:
        radius = radius * args.firework_size
        if eye is not None:
            dist = np.linalg.norm(p - np.array((eye[0], -eye[2], eye[1]), dtype=np.float64), axis=1)  # (eye: game axes)
            radius = np.maximum(radius, dist * FW_PIXEL * 1.5)
        radius = np.maximum(radius, 0.15)
        vel = np.zeros((n, 3))
        q, _, _ = decode_fireworks(before)
        if len(q) and args.firework_streak > 0:
            from mathutils.kdtree import KDTree
            tree = KDTree(len(q))
            for k, v in enumerate(q):
                tree.insert(v, k)
            tree.balance()
            reach = 150.0 / SHOT["fps"]
            for k in range(n):
                co, j, d = tree.find(p[k])
                if j is not None and d < reach:
                    vel[k] = (p[k] - q[j]) * SHOT["fps"]
        length = np.linalg.norm(vel, axis=1) * args.firework_streak
        stretch = 1.0 + length / (2.0 * radius)
        direction = np.where(length[:, None] > 1e-6, vel, np.array([0.0, 0.0, 1.0]))
        # the bake's brightness runs to 8 (white-hot flashes): above --firework-peak it is rolled off, so a burst
        # keeps its streaks instead of merging into one white disc that floods the drones' letters with glare
        peak = np.maximum(colour.max(axis=1, keepdims=True), 1e-6)
        rolled = args.firework_peak * (1.0 - np.exp(-peak / args.firework_peak))
        colour = colour * (rolled / peak)
        mesh = points_mesh("fireworks", p, floats={"size": radius, "stretch": stretch}, vectors={"dir": direction}, colours={"tint": colour})
    else:
        mesh = points_mesh("fireworks", np.zeros((0, 3)))
    refill([FIREWORKS], mesh)
    for k, lo in enumerate(FW_LIGHTS):
        if k < len(lights or []):
            x, y, z, reach, r, g, b = lights[k][:7]
            lo.location = (x, -z, y)
            peak = max(r, g, b, 1e-3)
            lo.data.color = (r / peak, g / peak, b / peak)
            # about a lamp's pool of light at half the reach (see --firework-light)
            lo.data.energy = 10.0 * reach * reach * peak * args.firework_light * args.night
            lo.data.use_custom_distance, lo.data.cutoff_distance = True, reach * 1.5
        else:
            lo.data.energy = 0.0


def place_beams(values):
    b = np.array(values, dtype=np.float64).reshape(-1, 11)
    # game (x, y, z) -> Blender (x, -z, y), for places and directions alike
    refill([BEAMS], points_mesh("beams", np.stack([b[:, 0], -b[:, 2], b[:, 1]], axis=1), floats={"length": b[:, 10]},
                                vectors={"dir": np.stack([b[:, 3], -b[:, 5], b[:, 4]], axis=1)}, colours={"tint": b[:, 6:9] ** 2.2 * b[:, 9:10]}))


def place_drones(values, eye, light=None):
    d = np.array(values, dtype=np.float64).reshape(-1, 3)
    zeros = np.zeros(len(d))
    # a drone is a point of light: about the same size in the picture near or far (droneSize() in src/lightshow.js)
    size = np.clip(np.linalg.norm(d - np.array(eye, dtype=np.float64), axis=1) / DRONE_FAR, 0.22, 3.0)
    # a drone changing place dims and comes back up as it settles (dronesAt()'s light in src/showfx.js): the game
    # shrinks its point with its brightness, so the same is done here (UNVERIFIED in Blender)
    if light is not None and len(light) == len(d):
        size = size * np.clip(np.array(light, dtype=np.float64), 0.0, 1.0)
    refill([DRONES], points_mesh("drones", np.stack([d[:, 0], -d[:, 2], d[:, 1]], axis=1), floats={"turn": zeros, "pitch": zeros, "size": size}, ints={"kind": zeros}))


# ------------------------------------------------------------------ street lamps (night)
if args.night > 0.3 and data.get("lamps"):
    lamp_mesh = bpy.data.meshes.new("lamp")
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.32)
    bm.to_mesh(lamp_mesh)
    bm.free()
    glow, gnt, gbsdf = new_material("lamp glow")
    gbsdf.inputs["Emission Color"].default_value = (1.0, 0.62, 0.3, 1)
    gbsdf.inputs["Emission Strength"].default_value = LAMP_GLOW * args.night
    lamp_mesh.materials.append(glow)
    lamp_lib = bpy.data.collections.new("lamp")
    lamp_lib.objects.link(bpy.data.objects.new("lamp", lamp_mesh))
    lp = np.array(data["lamps"], dtype=np.float64).reshape(-1, 3)
    zeros = np.zeros(len(lp))
    holder = point_cloud("street lamps", np.stack([lp[:, 0], -lp[:, 2], lp[:, 1]], axis=1), floats={"turn": zeros, "pitch": zeros, "size": zeros + 1}, ints={"kind": zeros})
    attach_scatter(holder, pick_scatter_group("lamp scatter"), lamp_lib)
    log("street lamps:", len(lp))

# The far city's street lights (points in the game). Kilometres off, a lamp is a dot that lights nothing
# anyone can see: a small glowing ball for the camera's rays only, bigger than life so it does not fall
# between pixels, and never sampled as a light (no noise, no cost in the light tree).
if args.night > 0.3 and data.get("farLamps") and not args.no_far:
    import bmesh
    far_mesh = bpy.data.meshes.new("far lamp")
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1.0)
    bm.to_mesh(far_mesh)
    bm.free()
    fglow, fnt, fbsdf = new_material("far lamp glow")  # (not "lamp glow ...": the haze dims these, as in the game)
    fbsdf.inputs["Base Color"].default_value = (0, 0, 0, 1)
    fbsdf.inputs["Emission Color"].default_value = (1.0, 0.62, 0.3, 1)
    fnt.links.new(math_node(fnt, "MULTIPLY", fnt.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"], args.far_lamp_glow * args.night), fbsdf.inputs["Emission Strength"])
    fglow.cycles.emission_sampling = "NONE"
    far_mesh.materials.append(fglow)
    far_lib = bpy.data.collections.new("far lamp")
    far_lib.objects.link(bpy.data.objects.new("far lamp", far_mesh))
    fp = np.array(data["farLamps"], dtype=np.float64).reshape(-1, 3)
    zeros = np.zeros(len(fp))
    holder = point_cloud("far street lamps", np.stack([fp[:, 0], -fp[:, 2], fp[:, 1]], axis=1), floats={"turn": zeros, "pitch": zeros, "size": zeros + 1}, ints={"kind": zeros})
    attach_scatter(holder, pick_scatter_group("far lamp scatter"), far_lib)
    log("far street lamps:", len(fp))

# The street's small extra lights (scene.json street.lights: x, z, height, r, g, b each; vending machines,
# bus shelters, the lamps of poles): small glowing balls that do light what is around them (pools on the
# pavement), dimmer than a street lamp.
if args.night > 0.3 and args.street and args.street_light_glow > 0 and (data.get("street") or {}).get("lights"):
    import bmesh
    _sl = np.array(data["street"]["lights"], dtype=np.float64).reshape(-1, 6)
    sl_mesh = bpy.data.meshes.new("street light")
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.22)
    bm.to_mesh(sl_mesh)
    bm.free()
    slm, slnt, slb = new_material("lamp glow street")  # ("lamp glow": the air leaves it a light source)
    slb.inputs["Base Color"].default_value = (0, 0, 0, 1)
    _tint = slnt.nodes.new("ShaderNodeAttribute")
    _tint.attribute_type, _tint.attribute_name = "INSTANCER", "tint"
    slnt.links.new(_tint.outputs["Color"], slb.inputs["Emission Color"])
    slb.inputs["Emission Strength"].default_value = args.street_light_glow * args.night
    sl_mesh.materials.append(slm)
    sl_lib = bpy.data.collections.new("street light")
    sl_lib.objects.link(bpy.data.objects.new("street light", sl_mesh))
    zeros = np.zeros(len(_sl))
    holder = point_cloud("street lights", np.stack([_sl[:, 0], -_sl[:, 1], _sl[:, 2]], axis=1), floats={"turn": zeros, "pitch": zeros, "size": zeros + 1},
                         ints={"kind": zeros.astype(int)}, colours={"tint": np.clip(_sl[:, 3:6], 0, None) ** 2.2})
    attach_scatter(holder, pick_scatter_group("street light scatter"), sl_lib)
    log("street lights:", len(_sl))

# ------------------------------------------------------------------ light and sky
# By day one physical sky does everything: Blender's Nishita model with its own sun disc, so the colour
# and strength of sunlight and skylight always belong together (low sun = warm light, long shadows).
# sun_rotation is a compass bearing: 0 puts the sun due north (+y), 90 due east (+x). Measured, not assumed.
# dusk (0 < night < 1, e.g. 0.55 on the Sumida shot) is lit by the physical sky with the sun at or just
# under the horizon, with the night's lights coming on in proportion; only night = 1 uses the night sky
day = 1.0 if args.night < 1.0 else 0.0
SUN_CORE, SUN_VEIL = (60.0, 0.014), (2.5, 0.11)  # the sun's glare: (brightness at the sun, angle in radians it falls to a third over)
# a low sun in the frame (the tower orbit at dusk has it right behind the lattice): the glare's strength
_glare = args.sun_glare if args.sun_glare is not None else (0.3 if 0.0 < args.night < 1.0 else 1.0)
SUN_CORE, SUN_VEIL = (SUN_CORE[0] * _glare, SUN_CORE[1]), (SUN_VEIL[0] * _glare, SUN_VEIL[1])
world = bpy.data.worlds.new("sky")
wn = use_nodes(world)
wn.nodes.clear()
bg = wn.nodes.new("ShaderNodeBackground")
wout = wn.nodes.new("ShaderNodeOutputWorld")
wn.links.new(bg.outputs["Background"], wout.inputs["Surface"])
if day > 0.5:
    sky = wn.nodes.new("ShaderNodeTexSky")
    physical_sky(sky, True)
    sky.sun_size = math.radians(0.9)  # a little larger than life: softer shadow edges
    sky.sun_elevation = math.radians(args.sun_elevation)
    sky.sun_rotation = math.radians(args.sun_bearing)
    if hasattr(sky, "sun_intensity") and args.night <= 0:  # (day only: dusk keeps its approved balance)
        sky.sun_intensity = args.sun_intensity
        log("sun intensity x%.2f" % args.sun_intensity)
    # The glare of the sun: the sky's own disc is a clean white circle, which no lens or eye ever sees.
    # A bright core that swallows the disc's edge and a wide faint veil; for the camera only, so the
    # light on the city stays exactly what it was.
    se, sb = math.radians(args.sun_elevation), math.radians(args.sun_bearing)
    to_sun = wn.nodes.new("ShaderNodeVectorMath")
    to_sun.operation = "DOT_PRODUCT"
    wn.links.new(wn.nodes.new("ShaderNodeTexCoord").outputs["Generated"], to_sun.inputs[0])
    to_sun.inputs[1].default_value = (math.sin(sb) * math.cos(se), math.cos(sb) * math.cos(se), math.sin(se))
    W = lambda op, a, b=None, c=None: math_node(wn, op, a, b, c)
    angle = W("ARCCOSINE", W("MINIMUM", W("MAXIMUM", to_sun.outputs["Value"], -1.0), 1.0))
    glare = W("ADD", W("MULTIPLY", W("EXPONENT", W("MULTIPLY", angle, -1.0 / SUN_CORE[1])), SUN_CORE[0]),
              W("MULTIPLY", W("EXPONENT", W("MULTIPLY", angle, -1.0 / SUN_VEIL[1])), SUN_VEIL[0]))
    glare = W("MULTIPLY", glare, wn.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"])
    lit = wn.nodes.new("ShaderNodeMix")
    lit.data_type, lit.blend_type = "RGBA", "ADD"
    lit.inputs[0].default_value = 1.0
    wn.links.new(sky.outputs["Color"], lit.inputs[6])
    tint = wn.nodes.new("ShaderNodeMix")
    tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
    tint.inputs[0].default_value = 1.0
    tint.inputs[6].default_value = (1.0, 0.9, 0.72, 1.0)
    wn.links.new(glare, tint.inputs[7])
    wn.links.new(tint.outputs[2], lit.inputs[7])
    wn.links.new(lit.outputs[2], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 1.0
else:
    # the deep blue just after dusk, paler and warmer over the city's glow at the horizon
    coord, sep, ramp = wn.nodes.new("ShaderNodeTexCoord"), wn.nodes.new("ShaderNodeSeparateXYZ"), wn.nodes.new("ShaderNodeValToRGB")
    wn.links.new(coord.outputs["Generated"], sep.inputs[0])
    wn.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    ramp.color_ramp.interpolation = "B_SPLINE"  # (linear steps between stops showed as bands)
    stops = ramp.color_ramp.elements
    # (below the horizon, beyond the far city's 16 km of ground: the dark of the night haze, not the glow)
    stops[0].position, stops[0].color = 0.0, (0.03, 0.026, 0.04, 1)
    stops[1].position, stops[1].color = 0.45, (0.008, 0.014, 0.045, 1)
    glow = stops.new(0.015)
    glow.color = (0.13, 0.09, 0.08, 1)
    mid = stops.new(0.12)
    mid.color = (0.05, 0.05, 0.1, 1)
    wn.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = args.night_sky  # the glow a city's sky gives back: unlit walls and roads read as dark, not as holes
    if args.sky == "night":
        # What the camera sees of the sky (the light it gives the city stays the ramp above): near-black blue
        # overhead, the city's own glow over the horizon (the night haze's colour, so the far city melts into
        # it), and stars. Divided by the background strength, which multiplies both.
        W = lambda op, a, b=None, c=None: math_node(wn, op, a, b, c)
        z = sep.outputs["Z"]
        k = 1.0 / max(args.night_sky, 1e-3)
        glow = wn.nodes.new("ShaderNodeMapRange")
        glow.interpolation_type = "SMOOTHERSTEP"
        glow.inputs["From Min"].default_value, glow.inputs["From Max"].default_value = 0.22, -0.01
        wn.links.new(z, glow.inputs["Value"])
        g2 = W("POWER", glow.outputs["Result"], 1.6)
        seen = mix_colour(wn, g2, tuple(c * k * args.night_zenith for c in (0.0016, 0.0026, 0.0075)), tuple(c * k for c in (0.078, 0.066, 0.1)))
        if args.stars > 0:
            cell = wn.nodes.new("ShaderNodeTexVoronoi")
            cell.voronoi_dimensions = "3D"
            cell.inputs["Scale"].default_value = 420.0
            cell.inputs["Randomness"].default_value = 1.0
            wn.links.new(coord.outputs["Generated"], cell.inputs["Vector"])
            pick = wn.nodes.new("ShaderNodeSeparateColor")
            wn.links.new(cell.outputs["Color"], pick.inputs[0])
            is_star = W("GREATER_THAN", pick.outputs[0], 0.986)  # (Tokyo's sky: only the brighter stars)
            core = W("MAXIMUM", W("SUBTRACT", 1.0, W("DIVIDE", cell.outputs["Distance"], 0.32)), 0.0)
            bright = W("POWER", W("MULTIPLY_ADD", pick.outputs[1], 1.0, 0.05), 3.0)
            high = wn.nodes.new("ShaderNodeMapRange")
            high.inputs["From Min"].default_value, high.inputs["From Max"].default_value = 0.06, 0.3
            wn.links.new(z, high.inputs["Value"])
            star = W("MULTIPLY", W("MULTIPLY", W("MULTIPLY", is_star, core), W("MULTIPLY", bright, high.outputs["Result"])), 6.0 * args.stars * k)
            twinkle_col = mix_colour(wn, pick.outputs[2], (0.8, 0.88, 1.0), (1.0, 0.92, 0.8))
            starlight = wn.nodes.new("ShaderNodeVectorMath")
            starlight.operation = "SCALE"
            wn.links.new(twinkle_col, starlight.inputs[0])
            wn.links.new(star, starlight.inputs["Scale"])
            add = wn.nodes.new("ShaderNodeVectorMath")
            add.operation = "ADD"
            wn.links.new(seen, add.inputs[0])
            wn.links.new(starlight.outputs[0], add.inputs[1])
            seen = add.outputs[0]
        cam_ray = wn.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"]
        wn.links.new(mix_colour(wn, cam_ray, ramp.outputs["Color"], seen), bg.inputs["Color"])
scene.world = world

# ------------------------------------------------------------------ the sky at the horizon
# Blender 5.x's physical sky takes no direction input (4.x's did), so it cannot be looked up "a little above
# the horizon". Below the horizon it turns dark blue, which showed as a dark line between the far city (16 km
# out) and the sky, and as dark blue haze. So the band of sky 1.5-2.5 degrees up is measured once, all round,
# by a tiny panorama render of the sky alone, and kept as a 64 x 1 picture indexed by compass bearing: the
# colour the haze fades to, and what the world shows below the horizon.
HORIZON = None


def measure_horizon(columns=64):
    probe = bpy.data.scenes.new("horizon probe")
    probe.world = world
    cd = bpy.data.cameras.new("horizon probe")
    cd.type, cd.panorama_type = "PANO", "EQUIRECTANGULAR"
    cd.latitude_min, cd.latitude_max = math.radians(1.5), math.radians(2.5)
    pc = bpy.data.objects.new("horizon probe", cd)
    probe.collection.objects.link(pc)
    pc.rotation_euler = (math.radians(90.0), 0.0, 0.0)  # looking north: north is the middle column, east to its right
    probe.camera = pc
    probe.render.engine = "CYCLES"
    probe.cycles.device, probe.cycles.samples, probe.cycles.use_denoising = "CPU", 32, False
    probe.render.resolution_x, probe.render.resolution_y, probe.render.resolution_percentage = columns, 4, 100
    probe.render.image_settings.file_format = "OPEN_EXR"
    path = os.path.join(PROBE_DIR, "horizon_probe.exr")
    probe.render.filepath = path
    with bpy.context.temp_override(scene=probe):
        bpy.ops.render.render(write_still=True, scene=probe.name)
    shot = bpy.data.images.load(path)
    px = np.array(shot.pixels[:], dtype=np.float32).reshape(-1, columns, 4).mean(axis=0)
    bpy.data.images.remove(shot)
    os.remove(path)
    band = bpy.data.images.new("horizon band", columns, 1, alpha=False, float_buffer=True)
    px[:, 3] = 1.0
    band.pixels.foreach_set(px.ravel())
    band.pack()
    bpy.data.scenes.remove(probe)
    log("horizon band: %.3f..%.3f (luminance, north %.3f)" % (px[:, :3].mean(1).min(), px[:, :3].mean(1).max(), px[columns // 2, :3].mean()))
    return band


def horizon_colour(nt, direction):
    """The measured horizon sky in the given direction (a vector socket, Blender axes). Returns a colour socket."""
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(direction, sep.inputs[0])
    at = nt.nodes.new("ShaderNodeCombineXYZ")
    # u = bearing / 360 + 0.5, the bearing clockwise from north (+y)
    nt.links.new(math_node(nt, "ADD", math_node(nt, "DIVIDE", math_node(nt, "ARCTAN2", sep.outputs["X"], sep.outputs["Y"]), 2.0 * math.pi), 0.5), at.inputs["X"])
    at.inputs["Y"].default_value = 0.5
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image, tex.interpolation, tex.extension = HORIZON, "Linear", "REPEAT"
    nt.links.new(at.outputs[0], tex.inputs["Vector"])
    return tex.outputs["Color"]


if day > 0.5:
    HORIZON = measure_horizon()
    # the world below 2 degrees: the measured band, blended in over the last degree
    gen = wn.nodes.new("ShaderNodeTexCoord").outputs["Generated"]
    up = wn.nodes.new("ShaderNodeSeparateXYZ")
    wn.links.new(gen, up.inputs[0])
    below = wn.nodes.new("ShaderNodeMapRange")
    below.interpolation_type = "SMOOTHSTEP"
    below.inputs["From Min"].default_value, below.inputs["From Max"].default_value = 0.035, 0.017
    wn.links.new(up.outputs["Z"], below.inputs["Value"])
    sky_node = next(n for n in wn.nodes if n.type == "TEX_SKY")
    if "Vector" in sky_node.inputs:
        # 5.2's sky takes a direction: below 1.2 degrees it is simply asked for the sky at 1.2 degrees, so the
        # ground-level haze and the world below the horizon are the sky's own horizon colour, seamlessly.
        # (The blend with the measured band below did not work in 5.2: blocks of horizon colour showed high
        # up in the sky, stepped by the band's 64 columns.)
        lifted = wn.nodes.new("ShaderNodeCombineXYZ")
        wn.links.new(up.outputs["X"], lifted.inputs["X"])
        wn.links.new(up.outputs["Y"], lifted.inputs["Y"])
        wn.links.new(math_node(wn, "MAXIMUM", up.outputs["Z"], 0.021), lifted.inputs["Z"])
        unit = wn.nodes.new("ShaderNodeVectorMath")
        unit.operation = "NORMALIZE"
        wn.links.new(lifted.outputs[0], unit.inputs[0])
        wn.links.new(unit.outputs[0], sky_node.inputs["Vector"])
    else:
        sky_in = bg.inputs["Color"].links[0].from_socket
        wn.links.new(mix_colour(wn, below.outputs["Result"], sky_in, horizon_colour(wn, gen)), bg.inputs["Color"])

# ------------------------------------------------------------------ clouds
# (tools/blender_extras.py, kept beside this script; the scene still builds without it)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import blender_extras
except ImportError:
    blender_extras = None
CLOUD_HEIGHT, CLOUD_WIND = 2200.0, (6.0, 2.0)  # dome clouds: metres up the layer is drawn at; drift east, north (m/s)


def dome_clouds():
    """A soft layer of fair-weather cumulus painted into the sky itself: no slices, so no steps at grazing
    angles, and nothing to cast shadows (cheap). Each sky direction is carried up to a plane CLOUD_HEIGHT up
    and a noise field there decides cloud or not; the clouds are lit like the sky's brightest band (the
    measured horizon) and warmed by a low sun, with darker bases; they thin out towards the horizon."""
    W = lambda op, a, b=None, c=None: math_node(wn, op, a, b, c)
    gen = wn.nodes.new("ShaderNodeTexCoord").outputs["Generated"]
    sep = wn.nodes.new("ShaderNodeSeparateXYZ")
    wn.links.new(gen, sep.inputs[0])
    z = W("MAXIMUM", sep.outputs["Z"], 0.02)
    t = clock_of(wn)
    at = wn.nodes.new("ShaderNodeCombineXYZ")
    wn.links.new(W("MULTIPLY_ADD", W("DIVIDE", sep.outputs["X"], z), CLOUD_HEIGHT, W("MULTIPLY", t, -CLOUD_WIND[0])), at.inputs["X"])
    wn.links.new(W("MULTIPLY_ADD", W("DIVIDE", sep.outputs["Y"], z), CLOUD_HEIGHT, W("MULTIPLY", t, -CLOUD_WIND[1])), at.inputs["Y"])
    warp = wn.nodes.new("ShaderNodeTexNoise")
    warp.inputs["Scale"].default_value, warp.inputs["Detail"].default_value = 1.0 / 4000.0, 2.0
    wn.links.new(at.outputs[0], warp.inputs["Vector"])
    moved = wn.nodes.new("ShaderNodeVectorMath")
    moved.operation = "MULTIPLY_ADD"
    wn.links.new(warp.outputs["Color"], moved.inputs[0])
    moved.inputs[1].default_value = (1500.0, 1500.0, 0.0)
    wn.links.new(at.outputs[0], moved.inputs[2])
    field = wn.nodes.new("ShaderNodeTexNoise")
    field.inputs["Scale"].default_value, field.inputs["Detail"].default_value, field.inputs["Roughness"].default_value = 1.0 / 2600.0, 7.0, 0.55
    wn.links.new(moved.outputs[0], field.inputs["Vector"])
    lo = 0.62 - 0.3 * args.cloud_cover
    dens = wn.nodes.new("ShaderNodeMapRange")
    dens.interpolation_type = "SMOOTHSTEP"
    dens.inputs["From Min"].default_value, dens.inputs["From Max"].default_value = lo, lo + 0.1
    wn.links.new(field.outputs["Fac"], dens.inputs["Value"])
    core = wn.nodes.new("ShaderNodeMapRange")
    core.inputs["From Min"].default_value, core.inputs["From Max"].default_value = lo + 0.05, lo + 0.22
    wn.links.new(field.outputs["Fac"], core.inputs["Value"])
    fade = wn.nodes.new("ShaderNodeMapRange")
    fade.interpolation_type = "SMOOTHERSTEP"
    fade.inputs["From Min"].default_value, fade.inputs["From Max"].default_value = 0.012, 0.09
    wn.links.new(sep.outputs["Z"], fade.inputs["Value"])
    alpha = W("MULTIPLY", W("MULTIPLY", dens.outputs["Result"], fade.outputs["Result"]), 0.95)
    low = max(0.0, min(1.0, (35.0 - args.sun_elevation) / 25.0))
    lit = mix_colour(wn, 1.0, horizon_colour(wn, gen), (1.0 + 0.0 * low, 0.97 - 0.06 * low, 0.92 - 0.16 * low), "MULTIPLY")
    shade = W("SUBTRACT", 1.35, W("MULTIPLY", core.outputs["Result"], 0.6))  # bright rims, greyer thick middles
    cloud = wn.nodes.new("ShaderNodeVectorMath")
    cloud.operation = "SCALE"
    wn.links.new(lit, cloud.inputs[0])
    wn.links.new(shade, cloud.inputs["Scale"])
    sky_now = bg.inputs["Color"].links[0].from_socket
    wn.links.new(mix_colour(wn, alpha, sky_now, cloud.outputs[0]), bg.inputs["Color"])
    log("dome clouds: cover %.2f at %d m" % (args.cloud_cover, CLOUD_HEIGHT))


if day > 0.5 and args.clouds == "dome" and args.night <= 0:  # (at dusk the dome turned the whole sky's light orange-grey)
    dome_clouds()
elif day > 0.5 and args.clouds == "slices" and blender_extras:
    blender_extras.add_clouds(scene, world, sun_bearing_deg=args.sun_bearing, sun_elevation_deg=args.sun_elevation)
    log("slice clouds added")


def measure_incident():
    """An incident light meter: a white matt card lying flat in the open under this sky and sun, rendered alone
    (a few pixels, many samples), measured. Returns its brightness (what albedo 1 comes out at)."""
    probe = bpy.data.scenes.new("light probe")
    probe.world = world
    me = bpy.data.meshes.new("white card")
    me.from_pydata([(-50, -50, 0), (50, -50, 0), (50, 50, 0), (-50, 50, 0)], [], [(0, 1, 2, 3)])
    mat = bpy.data.materials.new("white card")
    nt = use_nodes(mat)
    nt.nodes.clear()
    diffuse = nt.nodes.new("ShaderNodeBsdfDiffuse")
    diffuse.inputs["Color"].default_value = (1, 1, 1, 1)
    nt.links.new(diffuse.outputs[0], nt.nodes.new("ShaderNodeOutputMaterial").inputs["Surface"])
    me.materials.append(mat)
    card = bpy.data.objects.new("white card", me)
    probe.collection.objects.link(card)
    cd = bpy.data.cameras.new("light probe")
    cd.type, cd.ortho_scale = "ORTHO", 1.0
    pc = bpy.data.objects.new("light probe", cd)
    pc.location = (0.0, 0.0, 1.0)
    probe.collection.objects.link(pc)
    probe.camera = pc
    probe.render.engine = "CYCLES"
    probe.cycles.device, probe.cycles.samples, probe.cycles.use_denoising = "CPU", 512, False
    probe.cycles.sample_clamp_direct = probe.cycles.sample_clamp_indirect = 0.0
    probe.render.resolution_x = probe.render.resolution_y = 16
    probe.render.resolution_percentage = 100
    probe.render.image_settings.file_format = "OPEN_EXR"
    path = os.path.join(PROBE_DIR, "incident_probe.exr")
    probe.render.filepath = path
    with bpy.context.temp_override(scene=probe):
        bpy.ops.render.render(write_still=True, scene=probe.name)
    img = bpy.data.images.load(path)
    px = np.array(img.pixels[:], dtype=np.float64).reshape(-1, 4)
    bpy.data.images.remove(img)
    os.remove(path)
    for block in (probe,):
        bpy.data.scenes.remove(block)
    bpy.data.objects.remove(card)
    bpy.data.objects.remove(pc)
    bpy.data.meshes.remove(me)
    bpy.data.materials.remove(mat)
    bpy.data.cameras.remove(cd)
    white = float((0.2126 * px[:, 0] + 0.7152 * px[:, 1] + 0.0722 * px[:, 2]).mean())
    log("incident meter: a white card in the open measures %.3f (sun %.0f deg up, bearing %.0f)" % (white, args.sun_elevation, args.sun_bearing))
    return max(white, 1e-4)


if day > 0.5:
    WHITE = measure_incident()

# ------------------------------------------------------------------ camera
pose = json.loads(args.camera) if args.camera else {"pos": [data["spawn"]["x"], data["spawn"]["y"], data["spawn"]["z"]], "yaw": data["spawn"].get("yaw", 0), "pitch": -9, "fov": 70}
cam_data = bpy.data.cameras.new("camera")
cam_data.sensor_fit = "VERTICAL"
cam_data.angle_y = math.radians(pose.get("fov", 60))  # (60: the default of tools/still.mjs)
cam_data.clip_start, cam_data.clip_end = 0.4, 30000
if args.dof > 0:  # a lens, for close shots: focus on what the middle of the view hits unless --focus says
    cam_data.dof.use_dof = True
    cam_data.dof.aperture_fstop = args.dof
cam = bpy.data.objects.new("camera", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
# the game sets camera.rotation = (pitch, -yaw, 0) in 'YXZ' order; a Blender camera looks down its own
# -z with +y up just like a three.js one, so only the world axes need converting
yaw, pitch = math.radians(pose["yaw"]), math.radians(pose["pitch"])
game_cam = Matrix.Translation(pose["pos"]) @ Matrix.Rotation(-yaw, 4, "Y") @ Matrix.Rotation(pitch, 4, "X")
cam.matrix_world = GAME_TO_BLENDER @ game_cam
if args.dof > 0:
    if args.focus is None:
        eye = cam.matrix_world.translation
        ahead = (cam.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))).normalized()
        hit, at, *_ = scene.ray_cast(bpy.context.evaluated_depsgraph_get(), eye, ahead)
        args.focus = (at - eye).length if hit else 300.0
    cam_data.dof.focus_distance = args.focus
    log("depth of field: f/%.1f focused at %.1f m" % (args.dof, args.focus))

FRAMES = []
if SHOT:
    # The whole move is keyed, one key per frame, so that Cycles can blur the camera's own motion.
    scene.render.fps = int(round(SHOT["fps"]))
    scene.frame_start, scene.frame_end = 0, max(0, len(SHOT["frame"]) - 1)
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
    cam.rotation_mode = "QUATERNION"
    turn, last = GAME_TO_BLENDER.to_quaternion(), None
    # (with --camera as well, the shot's world is watched from that fixed view instead: handy for checking)
    for i, f in enumerate([] if args.camera else SHOT["frame"]):
        c = f["cam"]
        x, y, z, w = c["quat"]  # three.js order
        q = turn @ Quaternion((w, x, y, z))
        if last is not None and q.dot(last) < 0:
            q.negate()  # the same rotation; keeps in-between frames from spinning the long way round
        last = q
        cam.location = (c["pos"][0], -c["pos"][2], c["pos"][1])
        cam.rotation_quaternion = q
        cam_data.angle_y = math.radians(c["fov"])
        cam.keyframe_insert("location", frame=i)
        cam.keyframe_insert("rotation_quaternion", frame=i)
        cam_data.keyframe_insert("lens", frame=i)
    first, end, step = ([int(v) if v else None for v in args.frames.split(":")] + [None, None, None])[:3] if args.frames else (None, None, None)
    FRAMES = list(range(len(SHOT["frame"])))[slice(first, end, step)]
    for node in CLOCKS:
        for i in (0, len(SHOT["frame"])):
            node.outputs[0].default_value = i / SHOT["fps"]
            node.outputs[0].keyframe_insert("default_value", frame=i)
    # clouds drift with the shot's clock
    layer = bpy.data.objects.get("Cumulus layer")
    if layer and "drift_seconds" in layer:
        for i in (0, len(SHOT["frame"])):
            layer["drift_seconds"] = i / SHOT["fps"]
            layer.keyframe_insert('["drift_seconds"]', frame=i)
    log("shot \"%s\": %d frames at %g fps, rendering %d of them" % (SHOT.get("name", ""), len(SHOT["frame"]), SHOT["fps"], len(FRAMES)))

MECHA = None
if args.mecha:
    import blender_mecha
    MECHA = blender_mecha.Mecha(args.mecha, scene, night=args.night, glow=args.mecha_glow, flame=args.mecha_flame, light=args.mecha_light, trail=args.mecha_trail, log=log, key=args.mecha_key, rim=args.mecha_rim, wear=args.mecha_wear, trail_life=args.mecha_trail_life, trail_width=args.mecha_trail_width, paint_gamma=args.mecha_paint_gamma)
    if SHOT:
        if len(MECHA.frames) != len(SHOT["frame"]) or MECHA.bake.get("fps") != SHOT.get("fps"):
            log("mecha: WARNING the bake has %d frames at %s fps, the shot %d at %s" % (len(MECHA.frames), MECHA.bake.get("fps"), len(SHOT["frame"]), SHOT.get("fps")))
        MECHA.key(range(min(len(MECHA.frames), len(SHOT["frame"]))))
    else:
        MECHA.pose(args.mecha_frame, json.loads(args.camera)["pos"] if args.camera else None)


def pose_frame(i):
    """Put the camera, the traffic and the people where frame i of the shot has them."""
    scene.frame_set(i)
    if TRAFFIC:
        place_traffic(SHOT["frame"][i]["cars"])
    if TRAINS:
        place_trains(SHOT["frame"][i].get("trains") or [])
    if PEOPLE:
        place_people(SHOT["frame"][i]["people"], i / SHOT["fps"])
    if ORBS:
        place_orbs(SHOT["frame"][i].get("orbs") or [])
    if BEAMS:
        place_beams(SHOT["frame"][i].get("beams") or [])
    if DRONES:
        place_drones(SHOT["frame"][i].get("drones") or [], SHOT["frame"][i]["cam"]["pos"], SHOT["frame"][i].get("droneLight"))
    if FIREWORKS:
        place_fireworks(SHOT["frame"][i].get("fireworks"), SHOT["frame"][i].get("fwLights"),
                        SHOT["frame"][i - 1].get("fireworks") if i > 0 else None, SHOT["frame"][i]["cam"]["pos"])
    if MECHA and i < len(MECHA.frames):
        MECHA.pose(i, SHOT["frame"][i]["cam"]["pos"])

# ------------------------------------------------------------------ render settings
scene.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
# OptiX on the render server; Metal when trying the script out on a Mac; CPU if there is no GPU
backend = None
for kind in () if args.device == "cpu" else ("OPTIX", "METAL", "CUDA"):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
    except Exception:
        continue
    if any(d.type == kind for d in prefs.devices):
        backend = kind
        for d in prefs.devices:
            d.use = d.type == kind
        break
log("render device:", backend or "CPU")
cy = scene.cycles
cy.device = "GPU" if backend else "CPU"
if args.threads > 0:
    scene.render.threads_mode, scene.render.threads = "FIXED", args.threads
cy.samples = args.samples
cy.use_adaptive_sampling = True
cy.adaptive_threshold = args.noise
cy.use_denoising = args.denoiser != "off"
cy.denoiser = "OPTIX" if backend == "OPTIX" and args.denoiser != "oidn" else "OPENIMAGEDENOISE"
if cy.denoiser == "OPENIMAGEDENOISE":
    cy.denoising_prefilter = "ACCURATE"
    if hasattr(cy, "denoising_use_gpu"):
        cy.denoising_use_gpu = bool(backend)
log("denoiser:", cy.denoiser)
cy.filter_width = args.filter_width
cy.max_bounces, cy.diffuse_bounces, cy.glossy_bounces, cy.transmission_bounces = 6, 3, 4, 2
# The indirect clamp keeps fireflies down, but it is in absolute light: by day the sky alone is ~16, so the
# old 8 clipped most of the bounce light (dull shade, black forest). By day it scales with the daylight.
cy.sample_clamp_indirect = 8.0 if day <= 0.5 else max(8.0, 6.0 * WHITE)
log("indirect clamp %.1f" % cy.sample_clamp_indirect)
cy.caustics_reflective = cy.caustics_refractive = False
scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = args.width, args.height, 100
set_output_format = lambda: None  # (redefined below, once the compositor exists)
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_depth = "16" if args.format != "png8" else "8"  # the dark night sky bands visibly in 8 bits
if args.format == "exr":
    scene.render.image_settings.file_format, scene.render.image_settings.exr_codec = "OPEN_EXR", "DWAA"
scene.render.dither_intensity = 1.5
scene.render.filepath = os.path.abspath(args.out)
scene.view_settings.view_transform = args.transform
if args.transform == "AgX":
    try:
        scene.view_settings.look = args.look
    except TypeError:  # 5.x drops the "AgX - " prefix from the look names
        scene.view_settings.look = args.look.replace("AgX - ", "")

# ------------------------------------------------------------------ air
def add_aerial_perspective():
    """Distance fades everything towards the sky just above the horizon in the direction looked in, so the
    far ground runs into the sky without a seam. It is done inside the materials, by what the camera sees
    only, so that silhouettes stay clean and the sky itself is left alone."""
    group = bpy.data.node_groups.new("aerial perspective", "ShaderNodeTree")
    group.interface.new_socket(name="Shader", in_out="INPUT", socket_type="NodeSocketShader")
    group.interface.new_socket(name="Shader", in_out="OUTPUT", socket_type="NodeSocketShader")
    n, L = group.nodes, group.links.new
    gin, gout = n.new("NodeGroupInput"), n.new("NodeGroupOutput")
    # How much of the view is air, as the game's haze (src/shaders.js fog()): 1 - exp(-(distance * density)^2).
    # With the game's 0.00019: an eighth at 2 km, three fifths at 5 km, nearly all of it by 10 km, which is
    # where the far city fades out in the game.
    far = math_node(group, "MULTIPLY", n.new("ShaderNodeCameraData").outputs["View Distance"], args.haze)
    thin = math_node(group, "EXPONENT", math_node(group, "MULTIPLY", math_node(group, "MULTIPLY", far, far), -1.0))
    amount = math_node(group, "MULTIPLY", math_node(group, "SUBTRACT", 1.0, thin), n.new("ShaderNodeLightPath").outputs["Is Camera Ray"])
    air = n.new("ShaderNodeEmission")
    if day <= 0.5:
        # night: a dark, faintly violet air (the game's night fog, 0.082 0.07 0.088), so the far city sinks into
        # the dark with its lights still showing, rather than into the warmer glow just over the horizon
        air.inputs["Color"].default_value = (0.03, 0.026, 0.04, 1.0)
        air.inputs["Strength"].default_value = args.night_sky
    # by day: the sky a little above the horizon in the direction looked in (measured: see measure_horizon)
    if HORIZON is not None:
        look = n.new("ShaderNodeVectorMath")
        look.operation = "SCALE"
        L(n.new("ShaderNodeNewGeometry").outputs["Incoming"], look.inputs[0])
        look.inputs["Scale"].default_value = -1.0
        hz = horizon_colour(group, look.outputs[0])
        if args.haze_blue > 0:
            # Thin haze (a kilometre or two off) is bluer than the white wall of it at the horizon: the air
            # colour leans to a blue of the same brightness where the haze is thin.
            dot = n.new("ShaderNodeVectorMath")
            dot.operation = "DOT_PRODUCT"
            L(hz, dot.inputs[0])
            dot.inputs[1].default_value = (0.2126, 0.7152, 0.0722)
            blue = n.new("ShaderNodeVectorMath")
            blue.operation = "SCALE"
            blue.inputs[0].default_value = (0.72, 0.9, 1.25)
            L(dot.outputs["Value"], blue.inputs["Scale"])
            lean = math_node(group, "MULTIPLY", thin, args.haze_blue)  # thin = exp(-(d h)^2): 1 near, 0 far
            hz = mix_colour(group, lean, hz, blue.outputs[0])
        L(hz, air.inputs["Color"])
    blend = n.new("ShaderNodeMixShader")
    L(amount, blend.inputs[0])
    L(gin.outputs[0], blend.inputs[1])
    L(air.outputs[0], blend.inputs[2])
    L(blend.outputs[0], gout.inputs[0])
    done = 0
    for mat in bpy.data.materials:
        if not mat.node_tree or mat.name.startswith(("Cumulus", "lamp glow", "car lamp")):
            continue
        nt = mat.node_tree
        out = next((x for x in nt.nodes if x.type == "OUTPUT_MATERIAL" and x.is_active_output), None)
        if not out or not out.inputs["Surface"].links:
            continue
        surface = out.inputs["Surface"].links[0].from_socket
        wrap = nt.nodes.new("ShaderNodeGroup")
        wrap.node_tree = group
        nt.links.new(surface, wrap.inputs[0])
        nt.links.new(wrap.outputs[0], out.inputs["Surface"])
        mat.cycles.emission_sampling = "NONE"  # the air is not a lamp: nothing should aim light rays at it
        done += 1
    log("air: on %d materials" % done)



def finish_compositor():
    """Night: lamps, headlights and bright windows bleed a little into the dark around them. Day: a faint
    glare on the brightest highlights only (sun glints on glass and car paint), and a touch more colour.
    Thresholds are in scene light, so they are set once the exposure is known (EV)."""
    global GLARE
    final = rl.outputs["Image"]
    want = (2.5, 0.5, 0.45) if args.night > 0.3 else ((6.0 * 2.0 ** -EV, args.bloom, 0.5) if args.bloom > 0 else None)
    if want:
        glare = ct.nodes.new("CompositorNodeGlare")
        if "Type" in glare.inputs:  # 5.x: a menu socket
            glare.inputs["Type"].default_value = "Bloom"
        else:
            try:
                glare.glare_type = "BLOOM"
            except TypeError:
                glare.glare_type = "FOG_GLOW"
        for key, value in zip(("Threshold", "Strength", "Size"), want):
            if key in glare.inputs:
                glare.inputs[key].default_value = value
        ct.links.new(final, glare.inputs["Image"])
        final = glare.outputs["Image"]
    if day > 0.5 and abs(args.saturation - 1.0) > 1e-3:
        try:
            hs = ct.nodes.new("CompositorNodeHueSat")
            if "Saturation" in hs.inputs:
                hs.inputs["Saturation"].default_value = args.saturation
            else:
                hs.color_saturation = args.saturation
            ct.links.new(final, hs.inputs["Image"])
            final = hs.outputs["Image"]
        except Exception as e:  # (a renamed node or socket must not stop a render)
            log("saturation grade skipped:", e)
    ct.links.new(final, comp.inputs[0])


if BL5:  # the compositor is a node group whose Group Output is the picture
    ct = bpy.data.node_groups.new("compositor", "CompositorNodeTree")
    ct.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    scene.compositing_node_group = ct
    rl, comp = ct.nodes.new("CompositorNodeRLayers"), ct.nodes.new("NodeGroupOutput")
else:
    scene.use_nodes = True
    ct = scene.node_tree
    ct.nodes.clear()
    rl, comp = ct.nodes.new("CompositorNodeRLayers"), ct.nodes.new("CompositorNodeComposite")


def set_output_format():
    st = scene.render.image_settings
    if args.format == "exr":
        st.file_format, st.color_depth, st.exr_codec = "OPEN_EXR", "16", "DWAA"
    else:
        st.file_format = "PNG"
        st.color_depth = "16" if args.format == "png16" else "8"  # (8: Blender dithers, dither_intensity)


def measure(folder):
    """Render a thumbnail of the current view and return its average brightness."""
    keep = (scene.render.resolution_x, scene.render.resolution_y, cy.samples, scene.render.filepath, scene.render.use_motion_blur)
    scene.render.resolution_x, scene.render.resolution_y, cy.samples, scene.render.use_motion_blur = 384, 216, 16, False
    scene.render.image_settings.file_format = "OPEN_EXR"
    probe = os.path.join(PROBE_DIR, "exposure_probe.exr")
    scene.render.filepath = probe
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(probe)
    px = np.array(img.pixels[:], dtype=np.float64).reshape(-1, 4)
    lum = 0.2126 * px[:, 0] + 0.7152 * px[:, 1] + 0.0722 * px[:, 2]
    bpy.data.images.remove(img)
    os.remove(probe)
    scene.render.resolution_x, scene.render.resolution_y, cy.samples, scene.render.filepath, scene.render.use_motion_blur = keep
    set_output_format()
    return math.exp(np.log(np.clip(lum, 1e-5, None)).mean())  # geometric mean: the sun and sky do not dominate


def expose(average=None):
    """Set the exposure. Day, incident meter: from WHITE, so an 18% card lying in the open lands on --day-key,
    whatever the camera looks at: every day shot under this sun gets the same exposure (no pumping between
    cuts, and a bright skyline is not pulled down to grey). Day, scene meter: the old one, from the picture."""
    global EV
    if args.ev is not None:
        EV = args.ev
        how = "fixed by --ev"
    elif day > 0.5 and args.meter == "incident":
        EV = math.log2(args.day_key / (0.18 * WHITE)) + args.exposure
        how = "incident: white card %.3f" % WHITE
        if args.night > 0:  # dusk: the meter would make sunset as bright as noon; keep it a little dim
            EV += args.dusk_ev
            how += ", dusk %+.1f" % args.dusk_ev
    elif day > 0.5:
        # Metering alone would turn a shaded street as bright as an open skyline and burn out its sky. Like a
        # camera operator, follow the meter only most of the way from the exposure that suits full daylight.
        EV = DAYLIGHT_EXPOSURE + 0.7 * (math.log2(DAY_MID / average) - DAYLIGHT_EXPOSURE) + args.exposure
        how = "scene average %.4f" % average
    else:  # a night is meant to be dark: the lights set the level, not the average
        EV = NIGHT_EXPOSURE + args.exposure
        how = "night"
    scene.view_settings.exposure = EV
    for sock in SCREEN_DAY:  # day screens: as bright after exposure as --screen-day says
        sock.default_value = args.screen_day * 2.0 ** -EV
    for node in blender_street.DAY_SCALE:  # street lights' day share: as the game has it after exposure
        node.outputs[0].default_value = 2.0 ** -EV
    finish_compositor()
    log("exposure %+.2f stops (%s)" % (EV, how))


if args.dry_run:  # everything is built; pose a few frames to prove the per-frame parts work, and stop before any drawing
    for i in (sorted({FRAMES[0], FRAMES[len(FRAMES) // 2], FRAMES[-1]}) if SHOT and FRAMES else []):
        pose_frame(i)
        deps = bpy.context.evaluated_depsgraph_get()
        made = {}
        for inst in deps.object_instances:
            if inst.is_instance and inst.parent and inst.parent.original in (BEAMS, DRONES, ORBS):
                made[inst.parent.original.name] = made.get(inst.parent.original.name, 0) + 1
        log("dry run, frame %d: %s" % (i, ", ".join("%d %s" % (v, k) for k, v in sorted(made.items())) or "no show pieces"))
    log("dry run: scene built, nothing rendered")
    sys.exit(0)

OUT_DIR = os.path.abspath(args.out_dir or os.path.splitext(args.shot)[0]) if SHOT else os.path.dirname(scene.render.filepath)
os.makedirs(OUT_DIR, exist_ok=True)
if args.haze > 0:  # (by night the haze is the dark of the sky's horizon glow, as in the game)
    add_aerial_perspective()

if args.save_blend:
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.save_blend))


def write_timing(**entry):
    if args.timing:
        with open(args.timing, "a") as f:
            f.write(json.dumps(dict(entry, width=args.width, height=args.height, samples=args.samples)) + "\n")


if not SHOT:
    expose(None if (day > 0.5 and args.meter == "incident") or args.ev is not None or day <= 0.5 else measure(PROBE_DIR))
    built = time.time() - T0
    log("scene ready; rendering %dx%d at %d samples" % (args.width, args.height, args.samples))
    started = time.time()
    bpy.ops.render.render(write_still=True)
    log("rendered ->", scene.render.filepath)
    write_timing(still=os.path.basename(scene.render.filepath), build_s=round(built, 1), render_s=round(time.time() - started, 1))
else:
    out_dir = OUT_DIR
    scene.render.use_persistent_data = True  # the city is the same in every frame: keep it on the GPU
    # one exposure for the whole shot. The scene meter looks at the shot's own start, middle and end (of the
    # whole shot, not of the --frames given, so that a shot split over two cards gets one exposure)
    if day > 0.5 and args.meter == "scene" and args.ev is None:
        n = len(SHOT["frame"])
        levels = []
        for i in sorted({0, n // 2, n - 1}):
            pose_frame(i)
            levels.append(math.log(measure(PROBE_DIR)))
        expose(math.exp(sum(levels) / len(levels)))
    else:
        expose()
    if args.shutter > 0:
        scene.render.use_motion_blur = True
        scene.render.motion_blur_shutter = args.shutter
    built = time.time() - T0
    done, spent = 0, 0.0
    todo = [i for i in FRAMES if args.overwrite or not os.path.exists(os.path.join(out_dir, "%05d%s" % (i, EXT)))]
    log("scene ready in %.1fs; %d of %d frames to render" % (built, len(todo), len(FRAMES)))
    for i in todo:
        target = os.path.join(out_dir, "%05d%s" % (i, EXT))
        started = time.time()
        pose_frame(i)
        # written under a temporary name and renamed when complete, so a killed render never leaves a
        # half-written frame that a resumed run would take as done
        partial = os.path.join(out_dir, ".partial-%05d-%d%s" % (i, os.getpid(), EXT))
        scene.render.filepath = partial
        bpy.ops.render.render(write_still=True)
        os.replace(partial, target)
        took = time.time() - started
        done, spent = done + 1, spent + took
        left = (len(todo) - done) * spent / done
        log("frame %d (%d of %d) in %.1fs; ETA %dh%02dm" % (i, done, len(todo), took, left // 3600, left % 3600 // 60))
        write_timing(shot=SHOT.get("name", ""), frame=i, build_s=round(built, 1) if done == 1 else 0, render_s=round(took, 1))
    log("shot done: %d frames rendered -> %s" % (done, out_dir))
