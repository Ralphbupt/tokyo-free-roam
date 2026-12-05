# 租显卡渲染（T12）

在 Vast.ai 租一台 NVIDIA 显卡机器，用 Blender 5.2.3（和本机同版本）的 Cycles 渲整部片。本机只导出、上传、看图，不跑 Blender。

**规矩（项目规定）：租机器之前、销毁机器之前，都要先把价格报给用户、等用户确认。** 租前用 `gpu find render` 看含下载流量的总价，用下面的 `estimate.py` 算出预计机时和总价一起报。

## 实测数字（2026-11-27，RTX 5090 32 GB，$0.70/h）

| 项目 | 数字 |
| --- | --- |
| 装环境（`remote-setup.sh`，下载 Blender 385 MB） | 约 1 分钟 |
| 上传五个区的导出 + 镜头 + 模型（约 1.3 GB） | 约 1 分钟 |
| 搭场景（每个 Blender 进程一次） | 白天 11–12 秒，夜里 16 秒，灯光秀 28 秒 |
| 1280×720、64 采样，一帧 | 0.7–2 秒（看样用） |
| 2560×1440、256 采样（自适应 0.02），一帧 | 白天 5.2–6.9 秒，黄昏 5.5 秒，夜里 6–12 秒（歌舞伎町街景最慢） |
| 显存峰值 | 2–4 GB（720p），5.3 GB（1440p） |
| 本机导出一个区（`npm run export`） | 约 2 秒，内存峰值 1.7–2.3 GB，GLB 230–311 MB |

整片（剪辑表 v4，13 段，加前后各 6 帧余量）的机时和费用用 `python3 tools/render/estimate.py --price <每小时价格>` 按当前剪辑表算（远端 `job/` 里跑，或本机给 `--frames`）。夜景帧比白天慢一半，灯光秀镜头搭场景最慢。

### 第二次租机实测（2026-11-27 晚，RTX 5090，剪辑表 v9，含街道细节、新树、东京站、烟花）

2560×1440、256 采样，每帧秒数：白天 8.7–11.7，黄昏 7.0–9.1，夜景 9.1–14.8（丸之内站夜景、银座、歌舞伎町最慢），终场 8.1–9.1（烟花多时）；搭场景 14–23 秒；显存峰值约 5.6 GB。连续渲比单帧快约 8%（歌舞伎町：单帧 14.3 秒，115 帧连续中位 13.2 秒）。整片 13 段共 2,437 帧（含余量）：单卡纯渲染约 6.6 小时，加 30% 返工和杂项约 9 小时、$5.6（$0.62/h）；两张卡约 4.8 小时、$3.0（两卡机器单价更高，按实际报价算）。

**烟花要用加大上限的烘焙**：`FIREWORK_CAP=20000 node tools/bake-shots.mjs shots/tokyo/tower.json --fps 30`（默认 6000 点，终场大爆发时火花被抽稀成一圈圈小点）。Blender 端把每颗星画成沿运动方向拉长的发光胶囊（运动由前一帧最近点推出，`--firework-streak` 默认 1/30 秒），亮度上限 `--firework-peak 1.5` 防止爆点糊成白盘盖住无人机的字。

## 文件

| 文件 | 在哪跑 | 做什么 |
| --- | --- | --- |
| `sun.json` | 远端 | 每个镜头的太阳方位和高度（见"街道细节"一节） |
| `remote-setup.sh` | 远端 | 装系统库、ffmpeg、官方 Blender 5.2.3 linux-x64（校验 sha256），Cycles 设成 OptiX（不行就 CUDA），打印显卡和版本 |
| `upload.sh` | 本机 | 按清单上传：五个区的 `city.glb`、`scene.json`、`signs/`、`shots/`，`public/models`，剪辑表，`tools/blender_*.py`，`tools/render/` |
| `shotlist.py` | 远端 | **唯一知道镜头文件格式的地方**：读 `job/film.json` 和 `job/<区>/shots/NN-<镜头>.json`，列出每段要渲的帧 |
| `render-views.sh` | 远端 | 按检查机位文件（`shots/blender/*.json`）渲单帧，记耗时和显存 |
| `render-stills.sh` | 远端 | 定稿用：剪辑表每段渲中间一帧，全分辨率、成片采样 |
| `render-film.sh` | 远端 | 渲整片：可续渲、多卡分工、进度和剩余时间、每段压成 10-bit 中间片 |
| `variants.sh` | 远端 | 同一机位按几组参数各渲一张小图，比较外观参数 |
| `estimate.py` | 任意 | 机时和费用（读剪辑表，按 `--timing` 里每个镜头实测的秒数算） |
| `assemble-film.sh` | 远端 | 各段中间片 + 音乐 → 整片预览 |
| `pull.sh` | 本机 | 拉回小文件（单帧 JPEG、中间片 `.mov`），不拉逐帧原图 |
| `film.sh`、`queue_cut.sh`、`blender-watchdog.sh` | — | 原版曼哈顿的脚本，留作参考，不再用 |

## 步骤

**0. 本机准备**（不花钱）

```bash
for a in shibuya shinjuku tower marunouchi asakusa; do AREA=$a EXPORT_DIR=export/$a npm run export; done
npm run bake            # 镜头 → export/<区>/shots/
python3 tools/render/estimate.py --price 0.70 --frames 2100   # 先估一个价
gpu find render         # 看价格（含下载流量费）
```

把 `gpu find render` 的价格和 `estimate.py` 的总价报给用户，**用户确认后**再租：

```bash
gpu up render           # RTX 5090 裸机（只装 uv/tmux/rsync）
```

**1. 装环境**（约 1 分钟）

```bash
tools/render/upload.sh
gpu ssh
cd /root/work/render && bash tools/render/remote-setup.sh
```

看：最后一行是 `✓ 渲染环境就绪`，中间有 `CYCLES DEVICE OPTIX NVIDIA GeForce RTX 5090`。HIP 的警告可以忽略。

**2. 先出小图**（每张约 15 秒，大部分是搭场景）

```bash
W=1280 H=720 SAMPLES=64 tools/render/render-stills.sh out/quick
```

在本机 `tools/render/pull.sh out/quick renders/blender/gpu/quick` 拉回 JPEG 看。**看 JPEG，不要直接看 16 位 PNG**：看图工具把 16 位 PNG 转 8 位时会出现色块和色带（2026-11-27 查实：第一轮说的"夜空色带""天空色块"有一部分就是这个，原图是平滑的）。

**3. 定稿单帧**（全分辨率、成片采样，每张约 20 秒）

```bash
tools/render/render-stills.sh out/stills      # 2560x1440, 256 采样
```

本机 `tools/render/pull.sh stills`，用户看过定稿。`out/stills/timing.tsv` 里是每段的搭场景秒数、每帧秒数和显存峰值，用来更新报价：

```bash
python3 tools/render/estimate.py --price 0.70 --timing out/stills/timing.jsonl
```

**4. 渲整片**（用户确认外观和总价后）

```bash
tmux new -s film
tools/render/render-film.sh out/film
# 看进度：tail -f out/film/progress.log     暂停：touch PAUSE     继续：rm PAUSE
```

断了直接再跑同一条命令，已渲的帧会跳过。两张卡时自动把每段一分为二，各渲一半。渲完每段压成 `out/film/<段>.mov`（10-bit HEVC，CRF 12，夜空不出色带），逐帧 PNG 留在机器上。

**5. 合成带音乐的整片（在机器上）**

```bash
rsync <本机>/music/soundtrack.mp3 → 机器的 /root/work/render/job/soundtrack.mp3   # 音乐不在仓库里，单独传
tools/render/assemble-film.sh job/soundtrack.mp3 out/film      # → out/film/film.mp4（2560x1440，叠化、片尾字幕、音乐）
```

它按 `job/film.json` 把每段的起止秒数换算到中间片里（中间片从 `shotlist.py` 给的第一帧开始，带 6 帧余量），其余交给 `tools/assemble.mjs`（node 和中文字体由 `remote-setup.sh` 装）。

**6. 拉回、销毁**

```bash
tools/render/pull.sh film     # 本机：只拉 .mov、film.mp4 和日志，约 1–3 GB
```

确认每段都能播放、没有黑帧以后，**把已花费用（`gpu status`）报给用户，确认后**再 `gpu down`。注意 `gpu down` 只拉 train 档的 `logs/`，不会拉渲染结果，所以第 5 步的 `pull.sh` 一定先做。

## 外观参数（`blender_scene.py`，全部有默认值）

| 参数 | 默认 | 作用 |
| --- | --- | --- |
| `--sun` | afternoon | 太阳：afternoon（高 28°）、morning、noon、dusk（日落，分数夜景镜头自动用）、game |
| `--sun-relative` | 140 | 太阳放在镜头朝向顺时针 140° 的方向（侧后光）；999 = 关，用 `--sun-bearing` |
| `--meter` / `--day-key` / `--ev` | incident / 0.18 / 无 | 白天按入射光测光（同一太阳下每个镜头曝光一样）；`--ev` 直接定曝光 |
| `--dusk-ev` | -1.3 | 黄昏镜头比测光再暗多少档 |
| `--wall-albedo-max` / `--wall-albedo-knee` | 0.6 / 0.4 | 墙面和屋顶反照率上限（柔和压缩），解决"楼几乎全白" |
| `--glass-tilt` / `--glass-variation` | 0.012 / 0.25 | 白天玻璃：成片缓慢起伏，不再逐块乱闪 |
| `--leaf-gain` `--leaf-tint-gamma` `--leaf-floor` `--leaf-translucency` `--leaf-saturation` `--smooth-trees` | 4.5 / 0.5 / 0.06 / 0.2 / 1.15 / 1 | 树叶：提亮、柔化森林色调、透光 |
| `--haze` / `--haze-blue` / `--sky-dust` | 0.00012 / 0.6 / 0.03 | 空气透视：浓度、中距离偏蓝、天空的尘 |
| `--clouds` / `--cloud-cover` | dome / 0.3 | 白天天空里的程序积云（无阴影，黄昏自动关）；off 关；slices 是旧的分层云（有台阶） |
| `--grass-tone` | 0.85 | 草坪亮度（饱和度同时降两成） |
| `--look` / `--saturation` / `--bloom` | AgX - High Contrast / 1.08 / 0.25 | 色调、饱和度、高光辉光 |
| `--sky` / `--stars` | night / 0.6 | 夜空：近黑蓝 + 星星 + 地平线城市光；dusk = 旧的蓝调渐变 |
| `--sign-glow` / `--screen-glow` / `--screen-day` | 2.0 / 2.2 / 0.75 | 招牌夜里亮度、大屏夜里亮度、大屏白天亮度 |
| `--format` | png16 | png16 / png8（Blender 自带抖动）/ exr |
| `--dof` / `--focus` | 0 / 自动 | 景深（光圈 f 值），近景用 |
| `--sun-intensity` | 1.35 | 白天：物理天空里太阳 × 这个（天光不变），阳光和阴影分得更开；1 = 11-27 成片 |
| `--wall-tint` / `--wall-tint-jitter` | 0.65 / 0.16 | 多少比例的楼把墙色拉向东京常见的墙色（米色瓷砖、灰混凝土、深灰板、褐色砖等，按楼的种子选），每栋楼亮度再 ± 一点；屋顶跟楼一起变。0 = 11-27 成片 |
| `--show-join` / `--show-join-boost` | 0.45 / 1.6 | 灯光秀：只有这个比例的楼参加，参加的楼也只亮一部分窗户、各自亮度不同；1 = 11-27 成片（整面墙一起发光） |
| `--denoiser` | auto | auto / optix / oidn / off |

## 街道细节（2026-11-27 下午写的，还没在显卡上跑过）

导出多了 `street_*` 网格、`street/atlas.png`、`trains.glb`、`signs/signs-s.png`，每区 GLB 从约 260 MB 涨到约 375–411 MB（电线就有 50 万三角形）。材质在 `tools/blender_street.py`：

| 网格 / 数据 | Blender 里怎么画 | 参数 |
| --- | --- | --- |
| `street_lamps/signals/poles/signs/vending/bicycles/solids` | 顶点色 × 贴图（有的话）；自发光 = 光 × 贴图，夜里全亮，白天按"白天份额"折算到曝光后 | `--street-glow 1.5` |
| `street_wires` / `street_guard` | 近黑的线 / 白漆护栏 | — |
| `street_pavement` | 照搬 PAVEMENT_GLSL：边沟、路缘石、30×15 砖错缝、宽人行道深色带、黄色盲道和路口提示块 | — |
| `street_lots` | 照搬 LOT_GLSL：停车场白线、学校操场和跑道、神社砾石和参道、工地、空地、跑道、东京站花岗岩 | — |
| `street_paint` | 路面文字：透明度 = 贴图最亮通道，近处有磨损 | — |
| 路面 | MARKS 块：补过的沥青、铁井盖、路边雨水箅子 | `--ground-detail` |
| 铺地 | SURFACE==1：45–130 米外才出现的地块拼色 | `--ground-detail` |
| 电车 | `trains.glb` 四种车厢，每帧按烘焙的 `trains` 摆放；色带取线路颜色；车窗夜里亮；不锈钢车身 | `--trains`、`--train-window-glow 1.8` |
| `street.lights` | 夜里每个是一个小发光球，会照亮周围（自动售货机、公交站、电线杆灯） | `--street-light-glow 150` |
| 大屏 | 从 `signs-s.png` 轮播广告，按屏幕种子每 4–8 秒换一张，黑场转场 | `--screen-glow`、`--screen-day` |
| 银座发光外墙（招牌第 5 种） | 白天浅色玻璃百叶，夜里暖光 | `--sign-glow` |
| 东京塔灯光秀脉冲 | 灯光秀时塔身灯光按高度一波波地闪 | — |

**没做的**：红绿灯是静止的（用导出时 t=0 的状态，没按每帧的 `signals` 变）；大屏只有黑场一种转场，没有 LED 颗粒，宽屏不混入 signs-h 的海报；电车不停站。`--street 0` 可以整个去掉街道细节（比对或省时间）。

**车流密度**：剪辑表 clip 可以写 `"traffic": 3`，`bake-shots.mjs --film` 烘焙这个镜头时车是游戏默认密度的 3 倍（最多 420 辆），只改车，不改机位。夜景街道几个镜头（08–12）用了 3。

**片头加速、音乐起点、片尾**：`tools/assemble.mjs` 的 clip 可以写 `"speed": 2`（两倍速，隔帧取），`audio.from` 是音乐从第几秒开始，`title.lead` 让片尾字在画面黑之前就开始浮出。叠化的起点现在对齐到帧（以前四位小数会让叠化晚一帧，夜景环绕那段为此少了一帧，已改回）。

**每个镜头的太阳**：`tools/render/sun.json` 按 "区/镜头" 写方位和高度（白天四个用的是已经认可的定稿值，两个黄昏统一用 11 月底的日落方位 242°）。优先级：命令行 `--sun-bearing/--sun-elevation` > 烘焙文件里的 `sun` > 剪辑表 clip 的 `sun` > `sun.json` > `--sun-relative`。

## 下次租机先看什么（从便宜到贵）

每项都是 1280×720、64 采样的单帧，约 15–20 秒一张；整套约 10 分钟、$0.15。

1. `remote-setup.sh` + `upload.sh` 后先跑 `W=1280 H=720 SAMPLES=64 tools/render/render-stills.sh out/quick`，看日志里有没有 `Traceback`，以及 `trains: up to N cars`、`street lights: N`、`sun for this shot from ...`。街道代码一行都没在 Blender 里跑过，第一件事就是它能不能搭出场景。
2. 显存和每帧时间：`out/quick/timing.tsv`，和上次（白天 1.4 秒、夜里 2 秒、5 GB）比；如果搭场景明显变慢或显存翻倍，先用 `--street 0` 对比确认是街道细节造成的。
3. 人行道和路面（贴近地面的镜头）：表参道 `02`、丸之内 `04`。看铺砖、盲道、路缘石、补丁、井盖、雨水箅子是不是在对的位置、大小对、远处不闪；花纹太密或太淡就改 `blender_street.py` 里对应的常数。
4. 东京站广场 `04`：花岗岩铺地（lots 第 7 种）、红砖站房。
5. 路面文字（`street_paint`）：方向对不对（文字是否反了）、透明边缘是否干净。
6. 街道家具：灯杆、电线杆、电线（新宿和涩谷有，丸之内没有）、护栏、售货机。白天看颜色和材质，夜里看售货机和灯头的光会不会太亮或太暗（`--street-glow`、`--street-light-glow`）。
7. 电车：找一个有电车的镜头帧（日志 `trains: up to N cars` 大于 0 的），确认车厢朝向（车头朝前，不是横着或倒着）、贴在轨道上（高度）、色带颜色、夜里车窗亮。朝向不对就改 `place_trains` 里 `turn`/`pitch` 的正负号。
8. 大屏 `10`、`11`（涩谷十字路口夜景）：广告是否正着、比例对、不同屏幕不同广告；渲同一镜头隔几秒的两帧（`FRAME=first` 和默认中间帧）确认会换。
9. 银座夜景 `12`：发光外墙（暖色）有没有出现。
10. 灯光秀 `13`：塔身脉冲。
11. 两个黄昏 `05`、`06`：太阳方位改成 242° 以后和已认可的定稿比，粉色地平线还在不在；不如原来就把 `sun.json` 里这两条删掉（回到 `--sun-relative` 的结果）。
12. 都没问题再跑 2560×1440 的 `render-stills.sh` 定稿，然后更新 `estimate.py` 里的每帧秒数。

## 成片必须带的出处

片尾或说明里写上：

```
出典：国土交通省 Project PLATEAU
© OpenStreetMap contributors
Based on manhattan-free-roam (MIT License) — 见仓库 LICENSE
```
