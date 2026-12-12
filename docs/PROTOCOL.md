# 联机协议 / Multiplayer protocol (v1)

这个仓库只带客户端。联机是可选的：没有配置服务器时游戏完全单机运行。想自己搭服务器，按下面的格式实现即可。
This repository ships the client only. Multiplayer is optional: with no server configured the game is fully single-player. To run your own server, speak the format below.

The client side lives in `src/net-protocol.js` (codec, no dependencies: a server may copy it), `src/net.js` (connection), `src/multiplayer.js`, `src/remote-players.js`.

## Pointing the client at a server

| Setting | Where | Meaning |
| --- | --- | --- |
| `VITE_ROOM_URL` | build-time env (`.env.local`, never committed) | `""` (default): offline. `same-origin`: `wss://<site host>/ws`. Or a full `wss://…/ws` URL. |
| `?room=ws://host:port/ws` | page address | override, for testing against a local server |
| `?solo` | page address | force offline |

The HTTP API base is the room URL with `ws`→`http` and the trailing `/ws` removed.

## Endpoints a server provides

| Path | |
| --- | --- |
| `GET /health` | optional: liveness for monitoring. |
| `GET /api/status` | `{ multiplayer: bool, areas: [..], auth: { google: "<public OAuth client id or empty>", mock: bool }, requireAuth: bool, feedback: bool }`. `multiplayer:false` = kill switch: the client stays offline without opening a socket. `requireAuth:true` = only signed-in players may join rooms: a client without a session stays solo (and says why) instead of connecting. `feedback`: whether `POST /api/feedback` is available. A server with a world room adds `world: true`, `"world"` in `areas`, and `worldFrame: {lat0, lon0, mx, mz}` (see *World room*). CORS-enabled. |
| `GET /ws?area=<district>&shard=<0..15>` | WebSocket upgrade into one room. Districts: `shibuya shinjuku tower marunouchi asakusa`. On a server with a world room, also `area=world`, and every district URL leads into the same world room (see *World room*). |
| `POST /auth/google`, `POST /auth/refresh`, `GET/PUT/DELETE /me`, `GET /nick?name=` | optional accounts (below). |
| `POST /api/feedback` | optional: a player's feedback (below). |

## Room messages

Text frames are JSON control messages; binary frames are poses. All numbers in binary frames are little-endian.

### Client → server

| Message | Notes |
| --- | --- |
| `{"t":"hello","v":1,"name":"…","colour":0..11,"av":0..15?,"token":"…?","frame":"world"?}` | `frame` (optional, world room only): `"world"` = this client's poses and event positions are in the world frame even on a district URL. Must be the first message (servers drop connections that do not send it within 10 s). `token`: a session from `/auth/*`; the server then uses the account's nickname and marks it verified. `av` (optional): the avatar shown on foot and on the sword, an index into the client's cast (`src/avatars.js` `PICKABLE`: 0 shiba, 1 lucky cat, 2 daruma, 3 fox mask, 4 lantern; up to `AVATAR_SLOTS` = 16); a client draws its default (the shiba) for an index it does not know. Since the flying mount (2026-12): `av` = avatar + 8 × mount, mount 0 the sword, 1 the mecha (`src/mecha.js` `wireAv`), so 0–4 are on the sword and 8–12 in the mecha; servers keep and relay it like any other index. An older client does not know 8–12 and draws its default avatar on a sword. A client flies the mecha unless its player picked the sword (`src/settings.js` `game.rideChosen`). The mount is picked in the settings or on the start card; a change mid-session reconnects with a new `hello` (as a change of avatar or name does: the others get a `leave` and a `join`), so it shows at once. |
| binary **POSE**, 28 bytes | at most ~12–16 per second, only while moving (see layout). |
| `{"t":"ping","c":<client ms>}` | every 15 s; answered with `pong`. |
| `{"t":"time","mode":"real\|day\|dusk\|night"}` | ask the room for a time of day (`TIME_MODES`). |
| `{"t":"ev","k":"show","o":[x,y,z],"d":[dx,dy,dz]}` | the light show (G), fired from `o` along unit vector `d`. |
| `{"t":"ev","k":"emote","e":0..3}` | ♪ ！ ？ ♥ |
| `{"t":"ev","k":"horn"}` | |
| `{"t":"ev","k":"fx","f":0..255,"a":[up to 8 numbers]}` | generic room effect. `f:1` = fireworks, `a: [seed, x, y, z, yaw°]`: every client runs `planFromEvent({site:'auto', shells:'show', seed, seconds:45}, [x,y,z], yaw)` (src/fireworks.js), so all see the same show. |

### Server → client

| Message | Notes |
| --- | --- |
| `{"t":"welcome","v":1,"id","name","colour","av","vf","now":<server ms>,"cap","world":{…},"players":[{id,name,colour,av,vf}]}` | then one binary SNAP with everyone's latest pose. `name` may differ from the one asked for (cleaned, or replaced if reserved). `vf:1` = signed-in name. A world room lists only the players near the client and adds `frame`, `online`, `aoi` (see *World room*). |
| `{"t":"join",id,name,colour,av,vf}` / `{"t":"leave",id}` | A world room sends these when someone comes into or goes out of the client's range too; those carry `"aoi":1` (the player is still online, just far away). |
| `{"t":"online","n":<total>,"near":<shown>}` | world room only, only to world-frame clients: the room's online total (all world shards) and how many of them this client is shown; at most every 10 s, when it changed. |
| binary **SNAP** | poses that changed since the previous snapshot, at most ~15 per second. |
| `{"t":"pong","c","s":<server ms>}` | clock sync: offset = s − (c + now)/2 (keep the fastest round trip). |
| `{"t":"world","serverTime","timeMode","weather","by"}` | what the room shares besides players: the server's clock (ms), the time of day, and the weather (an object from the server's weather fetcher, or `null`; servers fetch it, browsers never call a weather API). Sent in the welcome (`world`) and whenever it changes; `busy:1` = a time request refused (too soon). The light show and fireworks set `night`. |
| `{"t":"ev",…,"from":id}` | an event relayed (validated) to everyone, sender included. A world room relays it by distance instead (see *World room*). |
| `{"t":"full"}` then close 4001 | room full: try `shard+1`. |
| `{"t":"denied","why":"signin"}` then close 4006 (`CLOSE_SIGNIN`) | the server requires sign-in and the `hello` had no valid session `token`. Clients stay solo and do not retry until the player signs in. |

A server that is about to restart sends `{"t":"bye","reason":"restart"}` and closes with 1012; clients reconnect after a random 1–4 s.

Close codes: 1012 restarting · 4001 full · 4002 timeout (silent 45 s) · 4003 too many bad messages · 4004 idle (not moved for 15 min; the client reconnects when the player moves) · 4005 protocol version changed (reload) · 4006 sign-in required (do not retry without a session) · 1009 message too big.

### POSE (client → server), 28 bytes

| Offset | Type | Field |
| --- | --- | --- |
| 0 | u8 | op = 1 |
| 1 | u8 | mode: 0 walk, 1 fly, 2 drive |
| 2 | u8 | vehicle: 0 sedan, 1 suv, 2 van, 3 truck, 4 bus, 255 none |
| 3 | u8 | flags: 1 lights, 2 teleport (snap, do not glide), 4 boost, 8 brake, 16 rest (stopped: last pose until it moves) |
| 4, 8, 12 | f32 ×3 | x, y, z in metres (+x east, +z south, y up; origin = the district's centre). y = feet when walking, eye when flying, car base when driving |
| 16 | i16 | yaw × 32767/π (0 = north, clockwise positive) |
| 18 | i16 | pitch × 32767/π |
| 20, 22, 24 | i16 ×3 | vx, vy, vz × 100 (m/s) |
| 26 | i8 | steer × 127 (−1..1) |
| 27 | u8 | sequence |

### SNAP (server → client)

Header 12 bytes: `u8 op=2`, `u8 count`, `u16 tick`, `f64 server time (ms)`. Then `count` entries of 30 bytes: `u16 id`, `u8 age` (×4 ms: how long before the server time the pose arrived), and bytes 1–27 of the pose. A pose's time is `server time − age`. Clients draw others ~130 ms in the past, interpolating between poses, extrapolating up to 300 ms along the last velocity, and jumping on a teleport flag or a change of mode.

## What a server must enforce (clients are untrusted)

Everything below is the server's job; the client does not rely on any of it being honoured by other clients.

- sizes: binary frames exactly 28 bytes; text ≤ 512 bytes; JSON must parse.
- rates (token buckets): poses ~16/s (burst 24, excess dropped); text ~3/s; per-kind event gaps (show 3 s per player and 1.5 s per room, horn 0.8 s, emote 0.6 s, fx 3 s per player and fireworks 6 s per room); time of day 4 s per room, 10 s per player.
- sanity: finite numbers; |x|,|z| ≤ 30 km; −60 ≤ y ≤ 3000; speeds clamped (walk 40, fly 300, drive 90 m/s); jumps beyond the mode's speed are flagged as teleports, and more than a few in a short time are refused.
- avatar: `av` kept only if it is an integer 0 ≤ av < 16 (`AVATAR_SLOTS`); anything else (missing, a string, out of range) becomes 0. It is relayed in `welcome` (own and others') and `join`.
- names: NFKC, letters/digits/space/`_-.·・ー` only, ≤ 16 characters; reserved words (admin, staff, 运营, 公式 …) refused; nickname of a signed-in account cannot be used by a guest. Clients render names as plain text only.
- strikes: malformed or forbidden messages count; after 40 the connection is closed.
- caps: players per room (50 by default; a world room 100), then the next shard. A world room also sends one client at most 64 players (the nearest).
- an origin allow-list for WebSocket upgrades and account writes; a kill switch.

## World room (optional)

A server may put the whole city into **one world room** (per shard) instead of a room per district, and show each player only the players near them. Clients written for district rooms keep working unchanged: the server translates for them.

**The world frame.** Metres, +x east, +z south, y up, north-aligned like the district frames, with its origin at **35.6855 N, 139.7525 E** and one pair of metres per degree: `mx = 111320 · cos(35.6855°) = 90417.575` per degree of longitude, `mz = 110574` per degree of latitude. A point (lat, lon) is `x = (lon − 139.7525) · mx`, `z = −(lat − 35.6855) · mz`. `/api/status` repeats these as `worldFrame`; a client should check them against its own and stay on its district frame (or offline) if they differ.

**Choosing the frame.** A client that connects with `area=world` (or says `"frame":"world"` in its hello) speaks the world frame: its POSEs, and the positions in its `show` (`o`) and fireworks (`a[1..3]`) events, are world coordinates, and so is everything it receives. A client on a district URL without `frame` is a *legacy* client: it speaks its district's frame (origin = the district's centre, `lat0/lon0/mx/mz` in the district's city file); the server converts its poses and event positions to the world frame (`x_w = ox + x·sx`, `z_w = oz + z·sz`, velocities scaled by the same `sx`, `sz`; y, yaw and pitch unchanged) and converts everything sent to it back. Legacy and world-frame clients see each other at the right places. The welcome's `frame` says which frame the server uses for this client.

**Who is shown.** The server buckets players into 500 m cells and, about twice a second, works out who each client is shown: players within **2 km** (the client walking or driving) or **5 km** (flying), kept until 1.15 times that, and beyond that for 10 s more while within 1.5 times that (so people do not flicker at the edge); at most **64** players (the nearest; ones already shown count as half as far). A player without a pose is not shown to others, except that a legacy client counts as standing at its district's spawn until its first pose. When someone comes into range the client gets `{"t":"join",…,"aoi":1}` (no `aoi` if that player connected less than 10 s ago) followed by a SNAP with their latest pose; when they go out of range, `{"t":"leave","id","aoi":1}`. A leave without `aoi` means the player left the room. SNAPs carry only the players shown: those nearer than 500 m at the full rate, those farther on every 2nd tick, beyond 2 km on every 4th (a pose flagged rest or teleport always goes at once, and a skipped latest pose is still sent on a later tick).

**Welcome.** `players` lists only the players shown at that moment (for a world-frame client usually none: it is shown people once it has sent its first pose). Added fields: `frame` (`"world"` or the district), `online` (players in all world shards), `aoi: {walk, drive, fly, out, max}` (the radii in metres, the keep factor, the cap).

**Events by distance** from where they happen: horn 300 m and emote 500 m from the sender; light show and fireworks 8 km from their `o` / `a[1..3]`; other `fx` 2 km. The sender always gets its own event. The time of day and the weather (`world` messages) stay room-wide, as do the event rate limits.

**Shards and caps.** `GET /ws?area=world&shard=n`; a full world room answers `full` / 4001 as before and the client tries `shard+1`. A legacy client's `area=<district>&shard=n` is the world room's shard n.

What a new client sends: `GET /ws?area=world&shard=0`, `{"t":"hello","v":1,…,"frame":"world"}`, POSEs and events in world coordinates. What it should do with what it gets: treat `join`/`leave` with `aoi:1` as "came into / went out of view" (keep the name in a roster if it shows one, no toast), show `online.n` (and `online.near`) as the player count, and draw only who it has had a `join` for.

How this client chooses (`src/net.js`, `src/world-frame.js`): it uses the world room only when `/api/status` answers `world: true` with a `worldFrame` equal to its own (to 1e-6); otherwise (no `world`, another frame, no status endpoint) it connects to its district's room as before. It asks `/api/status` again before every reconnect, so a server restarted with or without the world room is followed without a reload. In the world room it keeps one connection for the whole session, whichever districts it flies through. The page parameter `?districtroom` keeps it in district rooms (for testing the legacy path). A `join` without `aoi` is still announced (someone connected), one with `aoi` is not; the count shown is `online.n` (from the welcome's `online`, then `online` messages), never less than the players shown plus oneself.

## Accounts (optional)

`POST /auth/google {credential}` takes a Google Identity Services ID token. The server verifies its RS256 signature against Google's published keys, `aud` = its OAuth client id, `iss` = accounts.google.com, `exp`; then answers `{ token, exp, profile: { nick, settings, created } }`. The token is the server's own (HMAC-signed, 24 h, refreshable with `POST /auth/refresh` while in use, up to 30 days) and is sent as `Authorization: Bearer …` and in the room `hello`.
`GET /me` → profile; `PUT /me {nick?, settings?}` (settings ≤ 8 KB; a changed nick returns a new `session`); `GET /nick?name=` → `{ok, reason}` (`short | reserved | refused | taken`); `DELETE /me` removes the account.

## Feedback (optional)

`POST /api/feedback` with a JSON body (≤ 8 KB, `content-type: application/json`, no credentials, from an allowed Origin):
`{ category: "bug"|"idea"|"other", text: "≤ 1000 characters", contact?: "≤ 100 characters", meta: { area, pos: [x,y,z], mode: "walk"|"drive"|"fly", tour?, preset, scale, fps, gpu: "discrete"|"integrated"|"software"|"unknown", vw, vh, dpr, ua, lang, build, online, errors: [≤ 5 strings of ≤ 200] } }`.
Answers `{ok:true}`; 400 (invalid field), 403 (origin), 413 (too big), 429 (per address 5 an hour / 20 a day, or 500 a day overall), 503 (not available). Unknown `meta` fields are dropped; control characters are stripped. There is no endpoint to read feedback back.

