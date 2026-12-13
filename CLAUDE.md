# tokyo-blender

把东京做成浏览器里能开车、步行、御剑飞行的联机城市，再导进 Blender 用光线追踪渲染成短片。

- **线上**：https://tokyo.liko.page（Cloudflare Pages 项目 `tokyo-free-roam`）。客户端开源，房间服务器在 `server/`，不进公开仓库（`.gitignore` 已排除）。
- **范围是东京，不是某一个区。** 五个核心区全细节（`tools/area.mjs`：涩谷、新宿、东京塔/六本木、丸之内/东京站、浅草/晴空塔，每个约 3 公里见方），之外用 PLATEAU 全东京数据铺成低细节远景（`tools/far-city.mjs`）。
- 底座是 [manhattan-free-roam](https://github.com/huangserva/manhattan-free-roam)（MIT，提交 `bb92af6`）。原版说明在 `docs/UPSTREAM-README.md`，制作过程在 `docs/making-of.md`，待办在 `ROADMAP.md`。
- 给外部贡献者看的说明在 `README.md`、`README.zh-CN.md`、`CONTRIBUTING.md`，改了规矩要同步改那三份。

## 分工

- **主会话（Fable）只做规划、验收、决定下一步。** 实现和测量派给 `model: "opus"` 的子代理。
- 派工时写清四样：要改什么、设计上已经定了什么、怎么验证、哪些文件不许碰。
- 子代理的结论不直接采信。关键数字要有来源，画面要自己看过截图再验收。
- 浏览器截图和录制要独占开发服务器，这类任务不要并行派；并行的子代理各用一份独立拷贝和各自的端口。
- 子代理交回的是对主目录的 diff，主会话先试打补丁（`patch --dry-run`），再合并、跑检查、看图。

## 命令

```bash
AREA=shinjuku npm run data   # 下载 OSM → PLATEAU 楼体 → public/cities/<区>.json；不写 AREA 就是涩谷
npm run dev       # http://localhost:5183/?area=shinjuku
node tools/still.mjs shots/check-views.json renders/check --size 1280x720 --url "http://localhost:5183/?area=shibuya&solo"   # 八个固定检查机位的截图，需要 dev 在跑；不带 ?area= 会停在选区页。要指定时刻，在机位里加 "sky": {"time": "13:00", "weather": "clear"}
node tools/look-test.mjs renders/look --url http://localhost:5183   # 视角和操作 20 项，要 20/20
node tools/i18n-check.mjs --url http://localhost:5183               # 中日英没有漏翻，要 0
node tools/audit-street.mjs                                         # 路面上没有立着东西
node tools/test-astro.mjs                                           # 日月计算
npm run export    # 导出给 Blender：export/city.glb、scene.json
npm run bake      # 把镜头烘成逐帧机位
```

Overpass（OSM 下载服务）经常 504 或超时，`fetch-osm.mjs` 会换节点重试，已下好的文件会跳过。失败了隔几分钟再跑，不要改查询。

绿地和水面一直下不来时，用 `AREA=<区> node tools/nature-from-cache.mjs` 从 `data/raw/osm-cache/` 的全东京缓存里裁一份。涩谷的 `nature.json` 就是这么来的（2026-11-26），里面没有单棵树和码头。等 Overpass 恢复后可以 `node tools/fetch-osm.mjs --force` 换成完整的。

`shots/check-views.json` 是验收用的固定机位，八个：全景、站前高楼群、代代木公园、十字路口街景、夜景，以及三个站在人行道上的（`06-shopfront` 正对店面、`07-lane` 窄巷、`08-sidewalk` 沿街）。改前改后都用它截图对照；街面的改动必须看后三个，白天和夜里各一套。

`look-test` 在开发服务器开久了以后偶尔有一两项失败，是热更新造成的，重启 vite 再跑。`check-views.json` 的机位是涩谷的坐标，别的区会落在墙里。

## 联机和服务器

- 客户端：`src/net.js`、`src/multiplayer.js`、`src/remote-players.js`、`src/net-protocol.js`；协议写在 `docs/PROTOCOL.md`。改协议只加可选字段，不改已有字段的含义。
- 服务器：`server/`（私有）。测试 `node test/protocol.test.mjs`；`test/smoke.mjs` 需要先起一个本地服务器（见 `server/README.md`）。部署用 `server/scripts/deploy-docker.sh`，要用户点头。
- 每个区一个房间。没配 `VITE_ROOM_URL` 或网址带 `?solo` 时是单机。

## 发布

平时由流水线做：PR 跑 `.github/workflows/ci.yml`（测试加构建，不带密钥），`main` 只是开发主线，合并不发布；把 `production` 分支快进到 `main` 并推送才跑 `deploy.yml`（构建、发布、检查线上脚本）。手动发布的步骤：

```bash
node tools/weather-fetch.mjs --out public/weather.json
rm -rf dist; VITE_ROOM_URL=wss://<房间服务器>/ws npm run build
npx vite preview --port 5190          # 先在本地看构建结果
npx wrangler pages deploy dist --project-name tokyo-free-roam --branch main --commit-dirty=true
```

发布后必须用 curl 取线上的 `/assets/index-*.js`，确认是 200、类型是 JavaScript、大小对得上，再用浏览器打开。刚发布完时自定义域名可能把首页 HTML 当成新脚本返回，而 `/assets/*` 是永久缓存，浏览器一旦缓存就卡在加载页。真碰上了就改 `src/main.js` 里的 `window.__build` 让脚本换个文件名，重新发布。

## Making a film

The mecha film (about 30 s, 1080p60) is choreographed in `tools/mecha-shots.mjs` and recorded from the game itself. The full guide, with the checks and the Blender path, is in `docs/FILM.md`. With the dev server running:

```bash
node tools/mecha-film.mjs plan && python3 tools/mecha_score.py      # shot files, film order, cues, diagrams; then the score
node tools/record.mjs --film shots/mecha/film-draft-1.json --url http://localhost:5183 --width 960 --height 540 --fps 30 --samples 6
node tools/assemble.mjs shots/mecha/film-draft-1.json --out renders/preview/mecha-draft-1.mp4 --width 960 --height 540 --fps 30
node tools/mecha-film.mjs motion renders/preview/mecha-draft-1.mp4   # under 4 = a frozen stretch
```

- **Draft at 540p first** and show it to the user. Record 1080p60 (`--width 1920 --height 1080 --fps 60 --samples 16`) only after the draft is approved.
- **Every take goes in a new folder** (a film order of its own pointing at `renders/draft-N/` or `renders/capture-vN/`). Never overwrite a take that was accepted, and never pass `--overwrite` on one.
- **Look at contact sheets of every shot** (4 frames a second), not only the shots you changed, plus the `plan` report and `motion`. When the numbers and the pictures disagree, the pictures win.
- **No frozen landmark "full views".** Every shot needs a move, of the mecha or the camera. A still view of a tower with the mecha small or gone is dead air.
- Re-run the score after every `plan`: the mecha's sounds follow the shots.
- The title card carries the PLATEAU, OpenStreetMap and MIT credits (see `docs/FILM.md`).

## 数据从哪来

| 内容 | 来源 | 文件 |
| --- | --- | --- |
| 楼的轮廓和高度 | PLATEAU 实测，读 `data/raw/plateau-bin/<区码>.bin` | `tools/plateau.mjs`、`tools/plateau-buildings.mjs` → `data/raw/<区>/buildings.json` |
| 楼的名字、材质标签 | OSM，按中心点落在哪个 PLATEAU 轮廓里对上去 | 同上 |
| 道路、绿地、水面、树 | OSM | `tools/fetch-osm.mjs` → `data/raw/<区>/{roads,nature}.json` |
| 远景的水面、绿地、干道 | OSM 全东京缓存，从 Geofabrik 关东整包里抽出来 | `tools/osm-caches.py` → `data/raw/osm-cache/*.json`，`tools/far-city.mjs` 读 |
| 以上合成 | | `tools/build-city.mjs` → `public/cities/<区>.json` |

- 核心区列表在 `tools/area.mjs`，每个区是一个经纬度方框。工具用环境变量 `AREA` 选区，浏览器用 `?area=`。涩谷：南到涩谷站，北到代代木公园和明治神宫，约 2.4 × 3.1 公里，14,411 栋楼。
- `plateau-buildings.mjs` 把 PLATEAU 数据写成 Overpass 下载的格式，所以 `build-city.mjs` 不用知道楼换了来源。**东京的楼高不要用 OSM**，OSM 在东京只有百分之几的楼标了高度。
- 各区的 PLATEAU LOD2 原始数据（真实屋顶形状）在 `data/raw/lod2/<区码>/`，涩谷区是 `13113`，用 `AREA=<区> node tools/lod2-fetch.mjs` 只下需要的 1 公里网格。地标要真实造型时优先用它，不用花钱生成模型。
- 这些原始数据都在 `data/raw/` 里，不进 git。原来放在 `~/tokyo-nights` 的那份已经删了（2026-12-07），不要再引用那个目录。从零重建（约半小时，下载约 6 GB，最后留下约 8 GB，其中 LOD2 占 7.3 GB）：

```bash
node tools/fetch-plateau.mjs --list                                        # PLATEAU 目录 → data/raw/plateau-ckan.json
tools/fetch-convert-purge.sh $(node tools/fetch-plateau.mjs --codes far)   # 48 个市区町村 → data/raw/plateau-bin/（231 MB），逐个下载、转换、删原始 GML，峰值多占约 3.5 GB
curl -L -o data/raw/osm/kanto-latest.osm.pbf https://download.geofabrik.de/asia/japan/kanto-latest.osm.pbf   # 531 MB
python3 -m venv /tmp/osmenv && /tmp/osmenv/bin/pip install osmium         # 不进 package.json
/tmp/osmenv/bin/python -I tools/osm-caches.py data/raw/osm/kanto-latest.osm.pbf data/raw/osm-cache
for a in shibuya shinjuku tower marunouchi asakusa; do AREA=$a node tools/lod2-fetch.mjs; done   # LOD2，约 7 GB
```

  `far` 是远景实际读到的 48 个（23 区、12 个多摩市、川崎、12 个埼玉市町），`tools/fetch-plateau.mjs` 里的 `FAR`。更多说明见 `docs/TILES.md`。

## 坐标

- `city.json`、镜头文件、导出文件都用米，**+x 向东，+z 向南**，y 向上，原点是方框中心。
- Blender 是 z 向上，换轴在 `tools/blender_scene.py` 里做。

## 必须遵守

- **永远实时。** 时间和天气跟随东京此刻的实况，没有手动切换（T 键、时间流速、天气选项、灯光秀按键都已去掉，不要加回来）。日程里的花火大会只跟真实时间走，不能手动开场。`?time=` 只给工具和截图用。
- **涂鸦花火是例外（2026-12-14 定）。** 玩家可以自己画一发花火随时发射，这和日程里的花火大会是两类东西。第一版只有自己看得到，分享靠网址里的设计码；联机可见要等有了举报和屏蔽再开。白天不把天调黑。名字、界面、形象都用我们自己的，不照搬参考的那个网站。
- **界面文字都走 `src/i18n.js`**，每条要有中、日、英。
- **不要人形的行人。** 用户明确说过程序生成的人"太诡异"。行人数量在 `src/main.js` 里设成了 0，不要改回去，也不要主动提议加人。
- **妖怪 NPC 可以加（2026-12-14 定，"妖怪东京"）。** 不是人：取材民间传说的妖怪和吉祥物，造型原创，不用任何动画或游戏里的现成形象，和玩家角色（`src/avatar-cast.js`）同一套代码建模的做法。黄昏以后才出现，白天没有，跟真实时间走。慢慢加：先少量、定点，再分区，再互动，成群走动的放最后。座驾（机甲）也走这个世界观。
- **日本靠左行驶。** 车流、停车、路面标线都要按靠左来。原版是靠右。
- **广告牌和招牌不用真实品牌。** 用虚构的名字。
- **看图验收。** 每次改完都要截图，整张图看一遍，按"这能不能当成片的一帧"来判断，再用指标防止退步。指标和画面不一致时以画面为准。
- **一次只改一件事**，改前改后用同一机位各截一张，上下对照。
- **本机不跑重渲染。** 这台 Mac 是 M4 Pro 24 GB，大任务会卡死整机。本机 Blender 只渲单帧、低采样、1280×720 以下。整段渲染去租的显卡上跑。
- **租显卡用 Vast.ai**，命令是 `gpu`（在 `~/gpu`，说明见那里的 README）。租机器和销毁机器之前都要先把价格报给用户确认。租之前看下载流量单价，用 `gpu find` 看含流量的总价。
- 没被要求就不要 git commit、不要 push。部署服务器、改 DNS 或账号设置、发帖，都要用户先确认。
- **楼是实测数据，不要为了解决重叠去挪楼。** 改旁边摆放的东西（车、设施、路面）。
- **不要手改生成的文件**（`public/cities/*`、`public/signs/*`、贴图集），改 `tools/` 里的生成器再重新生成。店面门头的店名图集用 `python3 tools/make_signs.py --fascia` 单独生成（只写 `signs-f.png/json`）；不带参数整份重跑会改动仓库里现有的 `signs-h/s` 和 `signs.json`（它们不是由现在这版生成器生成的），先别这么跑。
- 发布成片时要带出处：`出典：国土交通省 Project PLATEAU`、`© OpenStreetMap contributors`，以及原项目的 MIT 声明（`LICENSE`）。

## 还是曼哈顿的地方

下面这些原样留着，等 `ROADMAP.md` 里对应的任务来改：

- `src/surroundings.js`、`src/surroundings-data.js`：城外远景（两条河、新泽西、几座桥）。现在在 `main.js` 里关掉了。
- `src/bridges.js` 里的皇后区大桥桁架。
- `tools/blender_empire.py`、`blender_extras.py`：渲染端残留的曼哈顿专用内容。
- `shots/manhattan/`：原片的镜头，只当格式样例用。
- `public/models/cars/`：模型文件里还有校车等美式车型。
- `ASSETS.md`：素材说明还是按原版写的，开源前要改。
