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
| `GET /api/status` | `{ multiplayer: bool, areas: [..], auth: { google: "<public OAuth client id or empty>", mock: bool }, requireAuth: bool, feedback: bool }`. `multiplayer:false` = kill switch: the client stays offline without opening a socket. `requireAuth:true` = only signed-in players may join rooms: a client without a session stays solo (and says why) instead of connecting. `feedback`: whether `POST /api/feedback` is available. CORS-enabled. |
| `GET /ws?area=<district>&shard=<0..15>` | WebSocket upgrade into one room. Districts: `shibuya shinjuku tower marunouchi asakusa`. |
| `POST /auth/google`, `POST /auth/refresh`, `GET/PUT/DELETE /me`, `GET /nick?name=` | optional accounts (below). |
| `POST /api/feedback` | optional: a player's feedback (below). |

## Room messages

Text frames are JSON control messages; binary frames are poses. All numbers in binary frames are little-endian.

### Client → server

| Message | Notes |
| --- | --- |
| `{"t":"hello","v":1,"name":"…","colour":0..11,"av":0..15?,"token":"…?"}` | must be the first message (servers drop connections that do not send it within 10 s). `token`: a session from `/auth/*`; the server then uses the account's nickname and marks it verified. `av` (optional): the avatar shown on foot and on the sword, an index into the client's cast (`src/avatars.js` `PICKABLE`: 0 shiba, 1 lucky cat, 2 daruma, 3 fox mask, 4 lantern; up to `AVATAR_SLOTS` = 16); a client draws its default (the shiba) for an index it does not know. |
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
| `{"t":"welcome","v":1,"id","name","colour","av","vf","now":<server ms>,"cap","world":{…},"players":[{id,name,colour,av,vf}]}` | then one binary SNAP with everyone's latest pose. `name` may differ from the one asked for (cleaned, or replaced if reserved). `vf:1` = signed-in name. |
| `{"t":"join",id,name,colour,av,vf}` / `{"t":"leave",id}` | |
| binary **SNAP** | poses that changed since the previous snapshot, at most ~15 per second. |
| `{"t":"pong","c","s":<server ms>}` | clock sync: offset = s − (c + now)/2 (keep the fastest round trip). |
| `{"t":"world","serverTime","timeMode","weather","by"}` | what the room shares besides players: the server's clock (ms), the time of day, and the weather (an object from the server's weather fetcher, or `null`; servers fetch it, browsers never call a weather API). Sent in the welcome (`world`) and whenever it changes; `busy:1` = a time request refused (too soon). The light show and fireworks set `night`. |
| `{"t":"ev",…,"from":id}` | an event relayed (validated) to everyone, sender included. |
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
- caps: players per room (50 by default), then the next shard.
- an origin allow-list for WebSocket upgrades and account writes; a kill switch.

## Accounts (optional)

`POST /auth/google {credential}` takes a Google Identity Services ID token. The server verifies its RS256 signature against Google's published keys, `aud` = its OAuth client id, `iss` = accounts.google.com, `exp`; then answers `{ token, exp, profile: { nick, settings, created } }`. The token is the server's own (HMAC-signed, 24 h, refreshable with `POST /auth/refresh` while in use, up to 30 days) and is sent as `Authorization: Bearer …` and in the room `hello`.
`GET /me` → profile; `PUT /me {nick?, settings?}` (settings ≤ 8 KB; a changed nick returns a new `session`); `GET /nick?name=` → `{ok, reason}` (`short | reserved | refused | taken`); `DELETE /me` removes the account.

## Feedback (optional)

`POST /api/feedback` with a JSON body (≤ 8 KB, `content-type: application/json`, no credentials, from an allowed Origin):
`{ category: "bug"|"idea"|"other", text: "≤ 1000 characters", contact?: "≤ 100 characters", meta: { area, pos: [x,y,z], mode: "walk"|"drive"|"fly", tour?, preset, scale, fps, gpu: "discrete"|"integrated"|"software"|"unknown", vw, vh, dpr, ua, lang, build, online, errors: [≤ 5 strings of ≤ 200] } }`.
Answers `{ok:true}`; 400 (invalid field), 403 (origin), 413 (too big), 429 (per address 5 an hour / 20 a day, or 500 a day overall), 503 (not available). Unknown `meta` fields are dropped; control characters are stripped. There is no endpoint to read feedback back.

