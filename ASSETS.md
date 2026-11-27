# 数据与素材的来源和授权 · Data and asset credits

代码用 MIT 协议（见 [LICENSE](LICENSE)）。仓库里不是代码的部分各有来源，列在这里。
Code is MIT. Everything in the repository that is not code is listed below with its source and licence.

## 仓库里有的 · In the repository

| 内容 | 位置 | 来源 | 授权 |
| --- | --- | --- | --- |
| 五个区的城市数据：楼的轮廓和高度 | `public/cities/<区>.json` | 国土交通省 [Project PLATEAU](https://www.mlit.go.jp/plateau/) 东京都 3D 都市模型，由 `tools/plateau-buildings.mjs`、`tools/build-city.mjs` 处理 | PLATEAU 的数据按[政府标准利用规约 / CC BY 4.0](https://www.mlit.go.jp/plateau/site-policy/) 提供。署名：出典：国土交通省 Project PLATEAU。本项目对数据做了裁剪和简化 |
| 地标和高楼的真实屋顶造型 | `public/cities/<区>.lod2.bin` | PLATEAU LOD2 建筑模型，由 `tools/lod2-*.mjs` 处理 | 同上 |
| 远景的全东京低细节楼体 | `public/cities/<区>.far.json` | PLATEAU，由 `tools/far-city.mjs` 处理 | 同上 |
| 道路、铁路、公园、水面、树的位置、楼名 | `public/cities/<区>.json`、`<区>.street.json` | [OpenStreetMap](https://www.openstreetmap.org/copyright)，由 `tools/fetch-osm.mjs`、`tools/build-city.mjs`、`tools/street-data.mjs` 处理 | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)。© OpenStreetMap contributors。再分发或修改这部分数据也要按 ODbL 署名并以同样的协议公开 |
| 车的 3D 模型 | `public/models/cars/*.glb` | 来自上游项目 manhattan-free-roam。**AI 生成内容**：上游用 [Tripo](https://www.tripo3d.ai/) 生成，再减面和压缩 | CC BY 4.0（上游的授权）。使用时请注明来自 manhattan-free-roam、由 Tripo 生成 |
| 树的贴图 | `public/models/trees/tree-*.png` | 由 `tools/tree-bake.mjs` 用程序生成（树形来自 `src/tree-geometry.js`） | 随代码，MIT |
| 招牌贴图 | `public/signs/*` | 由 `tools/make_signs.py` 用程序画出。店名全部是编的，如与真实店铺或品牌重名纯属巧合。文字用 macOS 自带的 Hiragino 字体栅格化成图片，仓库里不含字体文件 | CC BY 4.0 |
| 街道设施贴图 | `public/street/atlas.png` | 由 `tools/make_street_atlas.py` 用程序画出 | CC BY 4.0 |
| 广告海报 | `assets/ads.png` | 来自上游项目，由 `tools/make_ads.py` 用程序画出，品牌名是编的 | CC BY 4.0 |
| 东京塔、晴空塔、东京站等地标 | `src/` 里的代码 | 按公开的尺寸用代码搭建，没有使用第三方模型 | 随代码，MIT |
| 玩家形象（柴犬、猫、达摩、狐面、灯笼） | `src/avatars.js` | 用代码搭建 | 随代码，MIT |
| 星表（夜空里的恒星） | `public/stars.bin` | 耶鲁亮星星表第五版 Yale Bright Star Catalogue, 5th Revised Ed.（Hoffleit & Warren 1991，NASA ADC / CDS 星表 V/50），取自 [Smithsonian TDC](http://tdc-www.harvard.edu/catalogs/bsc5.html)，由 `tools/stars.mjs` 取 V ≤ 5.0 的 1,630 颗星、按自行推到 2026 年 | 美国政府资助的科学星表，未声明版权，按公有领域使用。署名：Hoffleit & Warren, *The Bright Star Catalogue*, 5th Revised Ed., Yale University Observatory / NASA ADC (1991) |
| 行星位置的轨道根数 | `src/astro.js` | JPL 的 [Approximate Positions of the Planets](https://ssd.jpl.nasa.gov/planets/approx_pos.html)（E. M. Standish）表 1 | 公开的科学数据 |
| 天气快照 | `public/weather.json` | [Open-Meteo](https://open-meteo.com/) 的接口，由 `tools/weather-fetch.mjs` 取得 | 数据为 CC BY 4.0；Open-Meteo 的免费接口限非商业用途 |
| 镜头和剪辑表 | `shots/` | 本项目 | 随代码，MIT |
| 制作过程文章 | `docs/making-of.md` | 上游项目讲曼哈顿版制作过程的文章，配图在上游仓库 | CC BY 4.0（上游的授权） |

## 仓库里没有的 · Not in the repository

| 内容 | 为什么没有 | 怎么得到 |
| --- | --- | --- |
| PLATEAU 原始 CityGML | 几个 GB | 从 [PLATEAU 数据门户](https://www.geospatial.jp/ckan/dataset/plateau-tokyo23ku) 下载，读取位置见 `tools/plateau.mjs` |
| OpenStreetMap 原始下载 | 可以随时重新下载 | `npm run data:fetch` |
| 给 Blender 用的树模型 | 只有渲染成片时需要 | `npm run trees:bake` |
| 成片的配乐 | 不随仓库分发 | 随成片收听 |
| 渲染出的画面和成片 | 体积大 | 按 `tools/render/README.md` 自己渲染 |
| 联机房间服务器 | 不在这个仓库里 | 协议见 [docs/PROTOCOL.md](docs/PROTOCOL.md)，可以自己实现 |

## 用到的开源软件 · Open-source software used

- [Three.js](https://threejs.org/)（MIT）：浏览器里的 3D 绘制，游戏运行时唯一的依赖。
- [Vite](https://vitejs.dev/)（MIT）：开发服务器和构建。
- [glTF-Transform](https://gltf-transform.dev/)、[meshoptimizer](https://github.com/zeux/meshoptimizer)、[Draco](https://github.com/google/draco)、[sharp](https://sharp.pixelplumbing.com/)：处理模型和贴图。
- [Blender](https://www.blender.org/)（GPL）：渲染成片。本仓库不包含 Blender，`tools/blender_*.py` 是在 Blender 里运行的脚本。
- [ffmpeg](https://ffmpeg.org/)：录制和合成视频。
- 底座：[manhattan-free-roam](https://github.com/huangserva/manhattan-free-roam)（MIT）。

## 商标和名称 · Names and trademarks

- 本项目是爱好者作品。建筑、车站和地点的名称只用来说明它们在地图上的位置，不代表与其所有者有任何关联。
- 招牌、广告和车辆上的名字都是虚构的。
- 真实建筑的外形来自公开的测绘数据，这里的授权不包含建筑所有者可能拥有的商标等权利。
