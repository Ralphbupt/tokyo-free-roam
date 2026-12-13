# Making the mecha film

*東京機巧 / TOKYO MECHA* is a 30-second film of the player's mecha flying through Tokyo at night. It unfolds in Shibuya, dashes down a street, dives between the Shinjuku towers, climbs and drops past the Skytree, loops round Tokyo Tower and stops in front of it under fireworks. A title card on black follows. The picture is the game itself: the browser draws every frame, and each frame averages several renders (motion blur, smooth edges). The score and the sound effects are computed from the same shot data. No footage, samples or generated images are used.

Everything here runs on a laptop. On an M4 Pro the final 1080p60 film takes about 7 minutes from scratch.

## The pipeline

| Step | Tool | Reads | Writes |
| --- | --- | --- | --- |
| Choreography | `tools/mecha-shots.mjs` (edit by hand) | — | — |
| Plan and check | `node tools/mecha-film.mjs plan` | `mecha-shots.mjs`, the city data | `shots/mecha/<area>.json`, `shots/mecha/film.json`, `shots/mecha/cues.json`, diagrams in `renders/mecha-plan/` |
| Pose preview | `node tools/mecha-film.mjs pose --shot N --at 0,1,2` | the same | `renders/mecha-plan/pose-N.png` |
| Recording | `node tools/record.mjs --film …` (dev server on) | `film.json`, `tools/mecha-driver.js` | one mp4 per shot |
| Score | `python3 tools/mecha_score.py` | `cues.json` | `renders/mecha/score.wav` and `score.json` |
| Assembly | `node tools/assemble.mjs …` | `film.json`, the takes, the score | the film |
| Checks | `node tools/mecha-film.mjs motion <video>`, contact sheets | the film | numbers, pictures |

**Choreography.** Each shot in `tools/mecha-shots.mjs` gives:

- an area;
- a duration and its place in the film (`film: [from, to]` in seconds);
- the mecha's path (keys or a function of time), its yaw, roll, facing and `reach` (arm pose);
- the camera (`pos`, `look`, `fov`, `roll`, `shake`);
- effects (`fx`: rim and key light, wing-tip trails, flame gain, fireworks, tower lights);
- an `intent` and a `music` line in words.

Helpers such as `keyed`, `polar`, `aimFor` and `ss` (smoothstep) keep moves smooth. `FILM` at the top holds the size, length, tempo (192 BPM, a bar is 1.25 s) and the title card.

**Plan.** `plan` turns the choreography into the game's shot files and the film order, then flies every shot with the game's own `MechaRig` against the game's own colliders. It prints a report per shot and draws a diagram per shot: top view, height and clearance over time, and framing thumbnails every 0.5 s. `MECHA_ROWS=1` adds a row every tenth of a second: screen height, in-frame share, screen position, distance, facing, tower share, acceleration, horizon. It takes about a second.

**Recording.** `record.mjs --film` opens each shot's district in a headless Chrome of its own and injects `tools/mecha-driver.js`, which flies the mecha and sets the film's lights. It steps time exactly, frame by frame. Each take is drawn under a temporary name in `renders/capture/` and then moved to the clip's `file`. An existing file is never replaced unless you pass `--overwrite`.

**Score.** `mecha_score.py` builds the music and the mecha's sounds from `cues.json`: unfold, thrusters (panned and pitched by the mecha's screen position and speed), whooshes past the lens, the air brake and the firework bursts. It writes a 48 kHz, 24-bit wav normalised to −14 LUFS, plus a json with its loudness and where the loudest onset sits at each cut. It needs numpy and scipy and takes about 6 seconds. **Re-run it after every `plan`**: the cuts are fixed to the bar lines, but the mecha's sounds follow the shots.

**Assembly.** `assemble.mjs` joins the clips with hard cuts, lays the score under them and fades the picture to black. It then sets the title card (see below) and encodes H.264 with AAC.

## Commands

Start the dev server first (any free port; the examples use 5183):

```bash
npm run dev
```

### A 540p draft (about 2 minutes, about 70 MB)

```bash
node tools/mecha-film.mjs plan
python3 tools/mecha_score.py

# a film order of its own, so the draft lands in a new folder
node -e "const f=require('./shots/mecha/film.json');for(const c of f.clips)c.file='renders/draft-1/'+c.shot+'.mp4';require('fs').writeFileSync('shots/mecha/film-draft-1.json',JSON.stringify(f,null,2))"

node tools/record.mjs --film shots/mecha/film-draft-1.json --url http://localhost:5183 --width 960 --height 540 --fps 30 --samples 6
node tools/assemble.mjs shots/mecha/film-draft-1.json --out renders/preview/mecha-draft-1.mp4 --width 960 --height 540 --fps 30
```

To redo only some shots, list their numbers (1-based) after the film file, e.g. `--film shots/mecha/film-draft-2.json 4 5 6`. Point the order's other clips at the earlier takes instead of recording them again.

On an M4 Pro a 5-second shot records in about 10 seconds, and all seven shots in about a minute plus page loads. The takes come to about 35 MB and the film to about 32 MB.

### The final 1080p60 (about 7 minutes, about 230 MB)

```bash
node -e "const f=require('./shots/mecha/film.json');f.fps=60;f.size=[1920,1080];for(const c of f.clips)c.file='renders/capture-v7/'+c.shot+'.mp4';require('fs').writeFileSync('shots/mecha/film-v7-1080.json',JSON.stringify(f,null,2))"

node tools/record.mjs --film shots/mecha/film-v7-1080.json --url http://localhost:5183 --width 1920 --height 1080 --fps 60 --samples 16
node tools/assemble.mjs shots/mecha/film-v7-1080.json --out renders/mecha/mecha-1080p60-v7.mp4 --width 1920 --height 1080 --fps 60
```

In film mode `record.mjs` draws at twice the output size (here 3840×2160) and shrinks with lanczos. With 16 samples a frame, the seven shots (1,692 frames) took 5.5 minutes on an M4 Pro, 7 to 15 frames a second depending on the shot. Assembly took about a minute. The takes come to 121 MB and the film to 112 MB.

Use a new `capture-*` folder for every take. Earlier, accepted takes stay where they are.

## Adding or changing a shot

1. Edit or add the shot in `tools/mecha-shots.mjs`: its `film` span on the bar lines, its area, mecha, camera and `fx`. To add a shot, append it to `SHOTS` and shift the later `film` spans.
2. Run `node tools/mecha-film.mjs plan --shot N` and read the report and the diagram (`renders/mecha-plan/NN-<shot>.png`). Repeat until it passes the checks below.
3. Check the pose from the shot's camera without a browser: `node tools/mecha-film.mjs pose --shot N --at 0,1,2,3,4`.
4. Re-run the full `plan` (it rewrites `film.json` and `cues.json`), then the score.
5. Record that shot alone as a 540p draft, assemble the draft and make contact sheets. Look at every frame of the sheet.
6. Only after the draft has been looked at and accepted, record at 1080p60.

## The checks a shot must pass

From `plan` (per shot):

- **No collisions.** The mecha and the camera stay clear of buildings, towers and the ground (`clearance min`, `inside:` must be empty).
- **Size on screen.** The mecha is mostly 15–45 % of the frame's height. Smaller reads as a speck at 1080p, larger loses the silhouette. Brief passes past the lens are the exception.
- **Screen travel.** The mecha's centre moves across the frame (`screen travel`). A subject parked in the middle of a moving camera looks pasted on, and one that never moves on screen makes a static shot.
- **Face share.** `face or chest to the camera` should be a good part of the shot; over the film we aim for about half. Long stretches of the mecha's back read as boxes.
- **Landmark complete.** When a landmark is the point of the shot, the tower must be whole in frame for part of it (`whole:`; for Tokyo Tower the tip, deck and three or more feet, for the Skytree 90 % of the height). A landmark cut off at the top is not a landmark shot.
- **Turn rate.** `view turn` under about 100 °/s outside a pass, with no single-frame spikes (`spikes: 0`). Faster pans strobe at 60 fps and make people dizzy.
- **Acceleration.** The mecha's acceleration stays plausible (a few g except in the brake). Jumps show as kinks in the path.

On the recorded film:

- **No frozen frames.** `node tools/mecha-film.mjs motion <video>` prints the mean frame-to-frame change every half second. Under 4 means the picture is close to still. A still "full view" of a landmark, with the mecha small or gone, is dead air: give every shot a move. The title card is the only planned still.
- **Contact sheets** at 4 frames a second for every shot. Look at all of them, not only the shots you changed: a fix in one shot can push the mecha off frame in the cut next to it.
- **Cuts on the beat.** The cuts fall on bar lines (4, 9, 14, 16.5, 19, 24 and 28.2 s); the score's json reports the onset at each one.
- **Audio.** About −14 LUFS integrated, true peak at or under −1 dBTP.
- **Frame counts.** Each take has `duration × fps` frames. The film is `28.2 s + 1.8 s` of title, minus a frame or two that ffmpeg drops at the very end.

## The title card

`FILM.title` in `mecha-shots.mjs` sets the lines (text, size as a share of the frame's height, top as a share of it), when they come up and the fade. When ffmpeg has no `drawtext` (Homebrew's build has none), `assemble.mjs` draws them with Pillow. `title.glyphs` maps single characters to another font: Hiragino Sans GB draws © as a dot, so © is set in Helvetica.

The card must carry these credits:

- `出典：国土交通省 Project PLATEAU` (building data),
- `© OpenStreetMap contributors` (roads, parks, water),
- `manhattan-free-roam, MIT License` (the game this is built on; see `LICENSE`).

Keep the source line at least 0.024 of the frame's height so it stays legible on a phone. Do not use real brands anywhere in the picture.

## Optional: rendering in Blender

The same shots can be rendered with Cycles. Steps:

1. Export the district: `AREA=tower EXPORT_DIR=export/tower npm run export`.
2. Bake the cameras and traffic: `node tools/bake-shots.mjs shots/mecha/tower.json --fps 60`.
3. Bake the mecha: `node tools/mecha-film.mjs bake --fps 60` and `node tools/mecha-film.mjs model`.
4. Render:

```bash
blender -b --python tools/blender_scene.py -- --root export/tower \
  --shot export/tower/shots/02-mecha-05-tower-orbit.json --mecha export/tower/mecha/02-mecha-05-tower-orbit.json \
  --frames 120:121:1 --out-dir renders/blender/test --width 1280 --height 720 --samples 64
```

Limits:

- **No heavy renders on this Mac.** On the M4 Pro (24 GB), render only single frames, at most 1280×720 and 64 samples, with one Blender at a time. Stop at about 14 GB of memory. A whole shot freezes the machine.
- **Whole shots go to a rented GPU** (Vast.ai, `~/gpu`), or to Kaggle if it fits there (16 GB per card, no bf16, a 12-hour session).
- **Ask the user first.** Renting or destroying a machine needs the user's approval after seeing the price, and so does uploading anything to Kaggle.
