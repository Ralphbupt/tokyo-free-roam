# 免费显卡渲染（Kaggle / Colab，备用）

正式整片在租的 RTX 5090 上渲（见 `tools/render/README.md`）。这里是备用路线：用 Kaggle Notebooks 或 Colab 免费版的显卡渲，适合试跑、补几段、或者手头没预算的时候。**还没在 Kaggle / Colab 上实际跑过。**

| | Kaggle | Colab 免费版 |
| --- | --- | --- |
| 显卡 | T4 ×2（16 GB，有 RT 核心，OptiX 可用）或 P100（16 GB，没有 RT 核心） | T4 ×1，不保证分得到 |
| 内存 | 约 29 GB：两个 Blender 进程（每个峰值约 11 GB）能并排跑 | 约 12.7 GB：**一个进程都可能被系统杀掉**（返回码 -9） |
| 时长 | 每周 30 小时，每次最多 12 小时 | 不定，闲置或长时间会断开 |
| 输出 | `/kaggle/working`，约 20 GB | 直接写 Google Drive |
| 要求 | 账号验证手机号；notebook 设置里 **Internet 打开** | Google 账号 |

## 文件

| 文件 | 在哪跑 | 做什么 |
| --- | --- | --- |
| `pack.sh` | 本机 | 把剪辑表用到的五个区的导出 + 渲染脚本打成一个 `export/free/tokyo-render.tar.zst`（约 2 GB），打印大小和 sha256 |
| `render.ipynb` | Kaggle / Colab | 识别平台 → 装系统库 → 下载 Blender 5.2.3（校验 sha256）→ 解包 → 打印显卡和 Blender 看到的 Cycles 设备 → 渲染 → 打包输出 |

notebook 不自己实现渲染：test 模式直接调用 `tools/blender_scene.py`（和 `render-film.sh` 一样的参数），film 模式直接调用 `tools/render/render-film.sh`。这两个脚本改了，重新打包就行。

## 1. 本机打包（不花钱）

```bash
for a in tower shibuya shinjuku marunouchi asakusa; do AREA=$a EXPORT_DIR=export/$a npm run export; done
npm run bake
tools/render/free/pack.sh                                   # → export/free/tokyo-render.tar.zst
AREAS=shibuya tools/render/free/pack.sh export/free/tokyo-shibuya.tar.zst   # 只要涩谷的小包（试跑够用）
```

包里的布局和 Vast.ai 上 `upload.sh` 传出来的 `/root/work/render` 一样：`render/tools/`（`blender_*.py` 和整个 `tools/render/`）、`render/job/film.json`、`render/job/models/`、`render/job/<区>/`（`models -> ../models`）、`render/public/{signs,street}/`、`render/MANIFEST.txt`。用 `.tar.zst` 不用 `.zip`，因为 Kaggle 会自动解开 zip，符号链接会丢（notebook 也会补建这些链接）。

notebook 里默认找的文件名是 `tokyo-render.tar.zst`；用小包的话把第一格的 `BUNDLE` 改成 `tokyo-shibuya.tar.zst`。

## 2. Kaggle

**网页操作：**

1. Datasets → New Dataset → 上传 `tokyo-render.tar.zst`，设为 Private，名字比如 `tokyo-render`。
2. 新建 Notebook → File → Import Notebook → 选 `render.ipynb`。
3. 右侧 Settings：Accelerator 选 **GPU T4 x2**，Internet 打开。Add Input → 选刚才的数据集。
4. 从上到下运行。第一次用默认的 `MODE = "test"`。

**命令行（可选，需要 `pip install kaggle` 和 `~/.kaggle/kaggle.json`；下面的命令会上传，确认后再跑）：**

```bash
# 数据集（默认私有）
mkdir -p /tmp/kds && cp export/free/tokyo-render.tar.zst /tmp/kds/
kaggle datasets init -p /tmp/kds          # 编辑 /tmp/kds/dataset-metadata.json："title": "tokyo-render", "id": "<用户名>/tokyo-render"
kaggle datasets create -p /tmp/kds        # 第一次
kaggle datasets version -p /tmp/kds -m "re-export"   # 以后更新

# notebook 作为 kernel 推上去跑（批量运行，跑完 /kaggle/working 保存为这个版本的输出）
mkdir -p /tmp/kk && cp tools/render/free/render.ipynb /tmp/kk/
kaggle kernels init -p /tmp/kk            # 编辑 kernel-metadata.json，见下
kaggle kernels push -p /tmp/kk
kaggle kernels status <用户名>/tokyo-render-free
kaggle kernels output <用户名>/tokyo-render-free -p renders/free/kaggle   # 跑完拉回输出
```

`kernel-metadata.json` 要改的字段：

```json
{
  "id": "<用户名>/tokyo-render-free",
  "title": "tokyo-render-free",
  "code_file": "render.ipynb",
  "language": "python",
  "kernel_type": "notebook",
  "is_private": true,
  "enable_gpu": true,
  "enable_internet": true,
  "dataset_sources": ["<用户名>/tokyo-render"]
}
```

注意：命令行推的 kernel 默认分到哪种显卡不一定是 T4 ×2（可能是 P100）；要 T4 ×2 时在网页 Settings 里选一次再保存版本最稳。`MODE`、帧范围等参数改 notebook 第一格再推。

**续渲：** 同一次会话里重跑渲染格会跳过已有的帧。但 Kaggle 的 `/kaggle/working` 只在"保存版本"（或命令行推的批量运行）结束时保存，会话断了里面的帧就没了；下一次会话不会自动接着上一版的输出渲。所以在 Kaggle 上一次只渲 12 小时内能渲完的量（用 `ONLY` 分批）。

**硬盘：** `/kaggle/working` 约 20 GB。16 位 PNG 在 2560×1440 时每帧可能 10 MB 以上，整片两千多帧会超；film 模式在 Kaggle 上建议 `EXTRA_ARGS = ["--format", "png8"]`，或者用 `ONLY` 分批、每批下载后清掉。

## 3. Colab

1. 把 `tokyo-render.tar.zst` 放到 Google Drive 的 `MyDrive/tokyo-render/`。
2. 打开 `render.ipynb`（上传或从 Drive 打开），运行时类型选 T4 GPU。
3. 从上到下运行，第二格会要求授权挂载 Drive。

输出写在 `MyDrive/tokyo-render/out/`，断线后重新连上、从头运行一遍，已经渲好的帧会跳过（`blender_scene.py` 先写临时名再改名，半帧不会被当成渲好）。Blender 和解开的包在 `/tmp/tokyo`，每次新会话要重新下载解包（约 2–3 分钟）。

**内存是最大的问题**：Colab 免费版约 12.7 GB 内存，一个 Blender 进程峰值约 11 GB（Mac 上实测，Linux 上未测）。notebook 在内存不到 14 GB 时会提示；如果 Blender 返回码是 -9，就是被系统杀掉了，只能换 Kaggle 或者用小场景（`EXTRA_ARGS = ["--no-far"]` 去掉远景等）。

## 4. notebook 参数（第一格）

| 参数 | 默认 | 作用 |
| --- | --- | --- |
| `MODE` | `"test"` | `test`：渲 `AREA/SHOT` 的 `FRAMES`；`film`：调用 `render-film.sh` 按剪辑表渲整片（续渲、多卡分工、压中间片都由它做） |
| `AREA` / `SHOT` / `FRAMES` | `shibuya` / `01-omotesando-meiji` / `100:105` | **第一次试跑的预设**：涩谷表参道镜头中间 5 帧 |
| `WIDTH` / `HEIGHT` / `SAMPLES` | 1280 / 720 / 64 | 成片用 2560 / 1440 / 256 |
| `DENOISER` | `auto` | 传给 `--denoiser`；检测到 P100 时自动改成 `oidn` |
| `SPLIT_GPUS` | `True` | test 模式：两张卡时起两个 Blender 进程，每个用 `CUDA_VISIBLE_DEVICES` 绑一张卡，帧交错分（每个进程只搭一次场景）；按每进程 13 GB 内存估算，内存不够自动只起一个。film 模式由 `render-film.sh` 自己按显卡数分 |
| `EXTRA_ARGS` | `[]` | 其他 `blender_scene.py` 参数 |
| `ONLY` | `""` | film 模式只渲某几段，名字是 `NN-<区>-<镜头>`，例如 `02-shibuya-omotesando-meiji` |
| `BUNDLE` / `DRIVE_DIR` | `tokyo-render.tar.zst` / `/content/drive/MyDrive/tokyo-render` | 包的文件名；Colab 上包和输出所在的 Drive 目录 |

test 模式结束时打印：每帧秒数、平均每帧秒数（单卡）、每个进程搭场景的秒数、总耗时折合每帧秒数（含搭场景，两卡并行时这个才是实际吞吐）、显存峰值。逐帧时间也追加在 `out/timing.jsonl`，日志在 `out/logs/`。最后一格把输出打成 `out-<模式>.zip`（film 模式只打包 `.mov`、日志和计时，不含逐帧图）。

Blender 固定为 5.2.3 linux-x64：`https://download.blender.org/release/Blender5.2/blender-5.2.3-linux-x64.tar.xz`（385 MB），sha256 `78486c018b4443efe5e75ab54c290ed8c15abafd249b862c2c9ce2530a918eec`（官方 `blender-5.2.3.sha256` 里的值，和 `remote-setup.sh` 下载校验的是同一个文件）。

## 还没验证的

- **驱动版本**：Blender 5.2 的 OptiX / CUDA 对 NVIDIA 驱动有最低版本要求，Kaggle 和 Colab 的驱动版本没核对过。第二格打印驱动版本，第五格打印 Blender 看到的 OptiX / CUDA 设备；两样都是空的就说明驱动太旧，只能 CPU（极慢，不要用）。
- **P100**：`blender_scene.py` 按 OptiX → Metal → CUDA 的顺序选设备。OptiX 在没有 RT 核心的卡上也能用（软件求交，慢一些），所以 P100 上大概率还是选 OptiX，没法强制 CUDA；notebook 只能把降噪改成 OIDN。要强制 CUDA 需要 `blender_scene.py` 加一个选项（见下）。
- **速度**：T4 大约是 5090 的几分之一，没量过。第一次试跑就是为了量这个。
- **搭场景**：5090 机器上 11–33 秒，那主要是 CPU 时间；Kaggle / Colab 的 CPU 只有 2–4 核，可能慢好几倍。所以每个进程要渲长一点的帧段。

## 需要别的脚本配合的地方（这里没改）

- `blender_scene.py`：`--device` 只有 `auto` / `cpu`。加 `--device cuda`（或 `optix`），让设备循环只试那一种，P100 上才能按要求用 CUDA。
- `render-film.sh`：每段压完 `.mov` 后可选删除逐帧 PNG（比如 `DROP_FRAMES=1`），Kaggle 20 GB 输出空间才装得下整片。
