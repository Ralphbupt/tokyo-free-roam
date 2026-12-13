# 东京漫游 Tokyo Free Roam

浏览器里的东京。五个区按实测楼体数据搭成，可以步行或飞行；时间和天气跟随东京此刻的实况，同一个区里的人能互相看到。

**在线玩：https://tokyo.liko.page** · [English](README.md)

> 本项目改自 huangserva 的开源项目 [manhattan-free-roam](https://github.com/huangserva/manhattan-free-roam)（曼哈顿漫游，MIT）：把城市从曼哈顿换成了东京，加了靠左行驶、实时时间和天气、联机。

- **五个区**，每个约 3 公里见方：涩谷、新宿、东京塔/六本木、丸之内/东京站、浅草/晴空塔。核心区之外的东京用低细节远景铺到 16 公里。
- **真实造型**：楼的轮廓和高度来自国土交通省 [Project PLATEAU](https://www.mlit.go.jp/plateau/)，几百栋地标和高楼用了真实屋顶造型；道路、铁路、公园来自 OpenStreetMap。
- **真实天空**：太阳、月亮、灯光、天气都跟随东京现在的状态。每晚有几处花火大会。
- **两种移动方式**：步行（一个小吉祥物）或飞行。街上有靠左行驶的车流和红绿灯；自己开车的功能暂时关闭，正在重做（网址加 `?drive` 可以打开测试）。
- **联机**：每个区一个房间；服务器支持时，全东京一个房间，每人只看到附近的人。客户端开源；房间服务器不在这个仓库里，但通信协议写在 [docs/PROTOCOL.md](docs/PROTOCOL.md)，可以自己实现。
- **成片流程**：同一座城市可以导出到 Blender，用 Cycles 光线追踪渲染（`tools/blender_*.py`、`tools/render/`）。

没有程序生成的行人，这是有意的。所有店名和广告都是编的。

## 运行

需要 Node 22 以上。

```bash
npm ci
npm run dev        # http://localhost:5183/?area=shibuya
```

五个区的城市数据已经在 `public/cities/` 里，不用下载任何东西。没有配置服务器时是单机模式。

区与区之间的地方（神田、秋叶原、上野；青山、外苑）是 1 公里见方的瓦片，不进 git（见 `docs/TILES.md`）。`npm run data:pull` 从 GitHub Release `tiles-v1` 下载到 `public/tiles/`；没有它们游戏照常运行，区与区之间是远景城市。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发服务器，端口 5183 |
| `npm run data:pull` | 下载区与区之间的瓦片到 `public/tiles/`（可选） |
| `npm run build` | 正式构建到 `dist/`（生成 WebP 贴图，去掉只给 Blender 用的文件） |
| `node tools/test-astro.mjs` | 太阳、月亮的计算对照参考值 |
| `node tools/look-test.mjs out --url http://localhost:5183` | 视角和操作的 20 项检查（需要开发服务器和 Chrome） |
| `node tools/i18n-check.mjs --url http://localhost:5183` | 中、日、英三种语言没有漏翻 |
| `node tools/audit-street.mjs` | 路面上没有立着东西，路口没有停车 |
| `node tools/still.mjs shots/check-views.json out --url "http://localhost:5183/?area=shibuya"` | 八个固定机位截图，用来做改前改后对照 |

常用网址参数：`?area=shinjuku`、`?lang=en`、`?time=13:00`（截图用；游戏本身永远是实时）、`?solo`（不联机）、`?room=ws://localhost:8787/ws`（连自己的房间服务器）。

机甲短片的做法（编排、录制、配乐、合成和检查）见 [docs/FILM.md](docs/FILM.md)（英文）。

## 重新生成城市数据

只有要改区域范围或生成器时才需要。要用到 `data/raw/` 里的原始数据（不进 git）：48 个市区町村的 PLATEAU 楼体轮廓和高度（231 MB，用 `tools/fetch-convert-purge.sh` 从 PLATEAU CityGML 重建）、从 Geofabrik 关东整包抽出的全东京 OpenStreetMap 缓存（`tools/osm-caches.py`）、各区的 PLATEAU LOD2（`tools/lod2-fetch.mjs`），以及每个区的 OpenStreetMap Overpass 下载。命令、大小和耗时见 `docs/TILES.md` 的“Rebuilding the source data”。

```bash
AREA=shinjuku npm run data     # OSM → PLATEAU 楼体 → public/cities/shinjuku.json
AREA=shinjuku npm run data:transit   # 只重做车站和铁路、地铁线路 → public/cities/shinjuku.transit.json
```

区域是 `tools/area.mjs` 里的经纬度方框。所有坐标用米，+x 向东，+z 向南，y 向上，原点是方框中心。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/` | 游戏本体（Three.js，没有框架）。`main.js` 负责组装，每个系统一个模块 |
| `public/cities/` | 每个区生成好的城市数据 |
| `public/models/`、`public/signs/`、`public/street/` | 车的模型、招牌和街道设施的贴图 |
| `tools/` | 数据流程、检查、截图和录制工具、Blender 脚本 |
| `shots/` | 镜头和成片的剪辑表 |
| `docs/` | 协议、制作过程 |

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。一句话：一个 PR 只改一件事，附上同一机位的改前改后截图。

## 出处与授权

- 代码：MIT，见 [LICENSE](LICENSE)。基于 [manhattan-free-roam](https://github.com/huangserva/manhattan-free-roam)（MIT），原版说明保留在 [docs/UPSTREAM-README.md](docs/UPSTREAM-README.md)。
- 楼体：出典：国土交通省 Project PLATEAU（https://www.mlit.go.jp/plateau/）。
- 道路、铁路、公园、水面：© OpenStreetMap contributors，ODbL 1.0。
- 天气：[Open-Meteo](https://open-meteo.com/)。
- 其余不是代码的内容：见 [ASSETS.md](ASSETS.md)。
