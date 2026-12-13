# Tokyo Free Roam

Tokyo in the browser. Walk or fly through five districts built from surveyed building data, at Tokyo's real time of day and weather, with other people in the same streets.

**Play: https://tokyo.liko.page** · [中文说明](README.zh-CN.md)

> A fork of [manhattan-free-roam](https://github.com/huangserva/manhattan-free-roam) by huangserva (MIT), rebuilt from Manhattan into Tokyo: new city data, left-hand traffic, real time and weather, multiplayer.

- **Five districts**, each about 3 km across: Shibuya, Shinjuku, Tokyo Tower / Roppongi, Marunouchi / Tokyo Station, Asakusa / Skytree. The rest of Tokyo is drawn out to 16 km as a low-detail far city.
- **Real shapes**: building footprints and heights from [Project PLATEAU](https://www.mlit.go.jp/plateau/) (MLIT), real roof shapes for several hundred landmarks and towers, roads, rails and parks from OpenStreetMap.
- **Real sky**: the sun, moon, lights and weather follow Tokyo right now. Every evening there are fireworks festivals at several sites.
- **Two ways to move**: walk as a small mascot, or fly. The streets have left-hand traffic and signals; driving yourself is switched off for now while it is reworked (`?drive` turns it on for testing).
- **Shared world**: one room per district, or, on a server that offers it, one room for all of Tokyo in which each player sees the people near them. The client is open source; the room server is not part of this repository, but its wire protocol is documented in [docs/PROTOCOL.md](docs/PROTOCOL.md), so you can write your own.
- **A film pipeline**: the same city exports to Blender and renders with Cycles (`tools/blender_*.py`, `tools/render/`).

No pedestrians are generated, on purpose. Every shop name and advert is made up.

## Run it

Node 22 or newer.

```bash
npm ci
npm run dev        # http://localhost:5183/?area=shibuya
```

The city data for all five districts is in `public/cities/`, so this works without downloading anything. With no server configured the game is single-player.

The land between the districts (Kanda, Akihabara, Ueno; Aoyama, Gaien) comes as 1 km tiles that are not in git (`docs/TILES.md`). `npm run data:pull` downloads them from the GitHub Release `tiles-v1` into `public/tiles/`; without them the game is the same, with the far city between the districts.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server on port 5183 |
| `npm run data:pull` | Download the tiles between the districts into `public/tiles/` (optional) |
| `npm run build` | Production build in `dist/` (adds WebP textures, leaves out Blender-only files) |
| `node tools/test-astro.mjs` | Sun and moon maths against reference values |
| `node tools/look-test.mjs out --url http://localhost:5183` | Camera and controls, 20 checks (needs the dev server and Chrome) |
| `node tools/i18n-check.mjs --url http://localhost:5183` | No untranslated text in zh / ja / en |
| `node tools/audit-street.mjs` | Nothing standing in a road, no car parked in a junction |
| `node tools/still.mjs shots/check-views.json out --url "http://localhost:5183/?area=shibuya"` | Eight fixed views for before/after comparison |

Useful URL parameters: `?area=shinjuku`, `?lang=en`, `?time=13:00` (for screenshots; the game itself always shows real time), `?solo` (never connect), `?room=ws://localhost:8787/ws` (use your own room server).

## Making a film

The game doubles as a film studio: the 30-second mecha film is choreographed in `tools/mecha-shots.mjs`, recorded frame by frame from the game in a headless Chrome, scored by a synth written in Python and assembled with ffmpeg. No footage or generated images are used. [docs/FILM.md](docs/FILM.md) covers the commands for a 540p draft and the final 1080p60, the checks every shot must pass, the credits the title card needs, and the optional Blender path.

## Rebuilding the city data

You only need this to change the districts or the generators. It needs source data in `data/raw/` (git-ignored): PLATEAU footprints and heights for 48 municipalities (231 MB, rebuilt from the PLATEAU CityGML with `tools/fetch-convert-purge.sh`), all-Tokyo OpenStreetMap caches built from the Geofabrik Kanto extract (`tools/osm-caches.py`), PLATEAU LOD2 for the districts (`tools/lod2-fetch.mjs`), and an Overpass download of OpenStreetMap for each district. The commands, sizes and times are in `docs/TILES.md`, under "Rebuilding the source data".

```bash
AREA=shinjuku npm run data     # OSM → PLATEAU buildings → public/cities/shinjuku.json
AREA=shinjuku npm run data:transit   # stations and rail/subway lines only → public/cities/shinjuku.transit.json
```

Districts are latitude/longitude boxes in `tools/area.mjs`. Coordinates everywhere are metres, +x east, +z south, y up, origin at the box centre.

## Layout

| Path | Contents |
| --- | --- |
| `src/` | The game (Three.js, no framework). `main.js` wires everything; one module per system. |
| `public/cities/` | Generated city data per district |
| `public/models/`, `public/signs/`, `public/street/` | Car models, sign and street-furniture atlases |
| `tools/` | Data pipeline, checks, screenshot and recording tools, Blender scripts |
| `shots/` | Camera shots and the edit of the film |
| `docs/` | Protocol, making-of, making the film (`FILM.md`) |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: one change per pull request, with before/after screenshots from the same camera.

## Credits and licences

- Code: MIT, see [LICENSE](LICENSE). Based on [manhattan-free-roam](https://github.com/huangserva/manhattan-free-roam) (MIT); its README is kept in [docs/UPSTREAM-README.md](docs/UPSTREAM-README.md).
- Buildings: 出典：国土交通省 Project PLATEAU (https://www.mlit.go.jp/plateau/).
- Roads, rails, parks, water: © OpenStreetMap contributors, ODbL 1.0.
- Weather: [Open-Meteo](https://open-meteo.com/).
- Everything else that is not code: see [ASSETS.md](ASSETS.md).
