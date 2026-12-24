# WHITE ALBUM 2 网页版

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)
[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

Forked from [CharAznable98/white-album-2-web](https://github.com/CharAznable98/white-album-2-web).

[在线游玩](https://white-album-2-web.pages.dev/) · 支持电脑和手机，收录 IC、CC、Coda、追加故事和两部特典小说。本地版本仅提供简体中文文本，保留原版配音。可在「系统设置」中调整字号与音量。

## 阅读操作

| 操作 | 电脑 | 手机 |
| --- | --- | --- |
| 继续阅读 | 单击或按空格 | 轻触画面 |
| 查看历史 | 右键或滚轮上滚 | 上滑 |
| 隐藏对白 | H | 下滑 |
| 打开菜单 | Esc | 点「菜单」 |
| 全屏 | F | 「菜单」→「全屏」 |

手机横屏时，点「···」可展开收起的工具栏。更多快捷键和手柄操作见游戏内的「操作说明」。

## 存档与换设备

存档保存在当前浏览器中。请用同一浏览器打开原来的网址继续游玩。

换设备或清除浏览器数据前，可在标题页选择「继续游戏」→「跨设备备份与恢复」→「导出全部进度」。在新设备上从同一位置选择「导入整包」。**导入会覆盖当前浏览器中的游戏进度。**

## 本地开发

项目使用 Vue 3、TypeScript 和 Vite+（`vp`）。请安装 Node.js 24.11 或更高的 24.x 版本，在项目根目录运行 `npm ci`。游戏资源不随仓库提供，首次启动前请选择一种方式准备 `public/`：

- 已有 `../wa2web-assets.tar.zst`：运行 `npm run assets:unpack`。
- 从线上站点同步：运行 `npm run assets:sync`。

运行 `npm run dev`，打开终端显示的本地网址。

- 直接编辑 `public/data/scripts/root/*.txt`（文本）或 `public/data/scenario/*.json`（场景指令），[更新清单](docs/FLOW.md#修改剧本)后运行 `node tools/check_scenes.mjs` 和 `npm run test:story`。
- `npm run check` 检查格式、代码规范与 Vue 类型；`npm run fmt` 格式化代码。
- `npm run build` 生成可部署的 `dist/`。

## Asset Overlay Workflow

Game assets under `public/` (`assets/`, `data/`, `manual/`, `favicon.png`) are gitignored and never committed to this repository.

- `npm run assets:unpack` — Extract `../wa2web-assets.tar.zst` into `public/` (preserves tracked shell files).
- `npm run assets:pack` — Archive the direct assets, including `assets/movies/*.mp4`, in `../wa2web-assets.tar.zst`. Identical files share hardlinks.
- `npm run assets:sync` — Reconstruct `public/` from the live Pages deployment, keeping only Simplified Chinese scripts.
- `npm run assets:verify` — Audit local code references, the manifest and all scenarios.

`npm run build` copies `public/` into `dist/` without rewriting the manifest. Serve the result on a static host that supports HTTP byte ranges and large files: the six CRF-16 HD movies are 59–245 MiB each.

[剧本与分支条件（含剧透）](docs/FLOW.md) · [更新记录](CHANGELOG.md)

原作及游戏素材版权归 Leaf 所有。请使用正版游戏。代码及工具部分采用 [MITNC-1.0](./LICENSE) 许可。
