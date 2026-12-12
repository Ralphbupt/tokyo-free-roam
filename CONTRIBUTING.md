# Contributing · 参与贡献

Thanks for wanting to improve the city. 中文在下半部分。

## How to send a change

1. Fork the repository and create a branch from `main`.
2. `npm ci`, then `npm run dev` (http://localhost:5183). Optional: `npm run data:pull` for the full-detail tiles between the districts.
3. Make **one change per pull request**. Small pull requests get merged; large mixed ones get asked to split.
4. Before and after the change, take stills from the same camera and put both in the pull request:
   ```bash
   node tools/still.mjs shots/check-views.json out/before --size 1280x720 --url "http://localhost:5183/?area=shibuya"
   ```
   The picture is the acceptance test. If a metric and the picture disagree, the picture wins.
5. Run the checks that apply to what you touched:
   - always: `npm run build` and `node tools/test-astro.mjs`
   - camera, controls, player: `node tools/look-test.mjs out --url http://localhost:5183` (20/20; if one or two fail after a long dev session, restart the dev server and rerun)
   - any visible text: `node tools/i18n-check.mjs --url http://localhost:5183` (every string needs zh, ja and en in `src/i18n.js`)
   - roads, street furniture, parked cars: `node tools/audit-street.mjs`
   - traffic and driving: `node tools/check-drives.mjs`, `node tools/check-keep-left.mjs`
6. Open the pull request against `main` and fill in the template.

## What CI does

- **Every pull request**: installs, runs the sun/moon tests and builds. Nothing is deployed and no secret is available to the run, so pull requests from forks are safe to run.
- **Merging does not publish.** The site is built from the `production` branch. A maintainer checks `main` in a browser, then fast-forwards `production` to it; that push runs the same checks and publishes to https://tokyo.liko.page.

The browser-driven checks (camera test, screenshots) need a GPU and are not run in CI; a maintainer runs them before merging anything that touches rendering or controls.

## Rules of the project

- **No pedestrians or generated people.** The player's avatars are mascots, not humans. Yokai and mascot creatures as NPCs are welcome (original designs from folklore, built in code like the avatars, out only after dusk).
- **Japan drives on the left.** Traffic, parking and road markings follow it.
- **No real brands** on signs, adverts or vehicles. Invent names.
- **Always real time.** There is no day/night switch and no weather switch; `?time=` exists for tools and screenshots only.
- **Buildings are surveyed data.** Do not move or reshape them to fix an overlap; fix the thing placed next to them.
- **Do not hand-edit generated files** (`public/cities/*`, `public/signs/*`, atlases). Change the generator in `tools/` and say which command regenerates them.
- **The room server is not in this repository.** Changes to the wire format go through `docs/PROTOCOL.md` and `src/net-protocol.js` first, and must stay backward compatible (new optional fields, never a changed meaning).
- Do not add dependencies without a reason in the pull request. The game has one runtime dependency (three.js).
- New assets need a licence line in `ASSETS.md`. Do not add music.

## Reporting a problem

Use the in-game feedback form (pause menu → Feedback) or open an issue with the district, what you did, what you expected, and a screenshot.

---

## 怎么提交改动

1. Fork 仓库，从 `main` 建分支。
2. `npm ci`，然后 `npm run dev`（http://localhost:5183）。可选：`npm run data:pull` 下载区与区之间的全细节瓦片。
3. **一个 PR 只改一件事。** 小的 PR 容易合并，大而杂的会被要求拆开。
4. 改之前和改之后，用同一个机位各截一组图，都放进 PR：
   ```bash
   node tools/still.mjs shots/check-views.json out/before --size 1280x720 --url "http://localhost:5183/?area=shibuya"
   ```
   验收看的是画面。指标和画面不一致时以画面为准。
5. 按改动的范围跑对应的检查：
   - 任何改动：`npm run build` 和 `node tools/test-astro.mjs`
   - 视角、操作、玩家：`node tools/look-test.mjs out --url http://localhost:5183`（要 20/20；开发服务器开久了偶尔会有一两项失败，重启后再跑）
   - 任何界面文字：`node tools/i18n-check.mjs --url http://localhost:5183`（每条文字在 `src/i18n.js` 里都要有中、日、英）
   - 道路、街道设施、停放车辆：`node tools/audit-street.mjs`
   - 车流和驾驶：`node tools/check-drives.mjs`、`node tools/check-keep-left.mjs`
6. 向 `main` 提 PR，按模板填写。

## 流水线做什么

- **每个 PR**：安装依赖、跑日月计算测试、构建。不部署，也拿不到任何密钥，所以来自 fork 的 PR 可以放心运行。
- **合并不等于发布。** 线上站点从 `production` 分支构建。维护者在浏览器里检查过 `main` 之后，把 `production` 快进到 `main`；这次推送会跑同样的检查，然后发布到 https://tokyo.liko.page。

需要浏览器和显卡的检查（视角测试、截图）不在流水线里跑；涉及渲染或操作的改动，维护者合并前会在本机跑。

## 项目规矩

- **不要行人，不要程序生成的人。** 玩家形象是吉祥物，不是人。妖怪和吉祥物 NPC 可以加（取材民间传说的原创造型，和玩家角色一样用代码建模，黄昏以后才出现）。
- **日本靠左行驶。** 车流、停车、路面标线都按靠左。
- **招牌、广告、车辆上不用真实品牌。** 用编的名字。
- **永远实时。** 没有昼夜切换和天气切换；`?time=` 只给工具和截图用。
- **楼是实测数据。** 不要为了解决重叠去移动或改楼，改旁边摆放的东西。
- **不要手改生成的文件**（`public/cities/*`、`public/signs/*`、各种贴图集）。改 `tools/` 里的生成器，并写明用哪条命令重新生成。
- **房间服务器不在这个仓库里。** 改通信格式要先改 `docs/PROTOCOL.md` 和 `src/net-protocol.js`，并且保持向后兼容（只加可选字段，不改已有字段的含义）。
- 没有充分理由不要加依赖。游戏运行时只有一个依赖（three.js）。
- 新素材要在 `ASSETS.md` 里写明授权。不要加音乐。

## 反馈问题

用游戏里的反馈表单（暂停菜单 → 反馈），或者开 issue，写清在哪个区、做了什么、期望什么，并附截图。
