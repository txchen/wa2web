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

游客存档保存在当前浏览器中。请用同一浏览器打开原来的网址继续游玩。登录「云存档」后可跨设备同步，建议使用独立密码。

换设备或清除浏览器数据前，可在标题页选择「继续游戏」→「跨设备备份与恢复」→「导出全部进度」。在新设备上从同一位置选择「导入整包」。**导入会覆盖当前浏览器中的游戏进度。**

## 本地开发

项目使用 React、TypeScript 和 Vite。仓库只提供代码和工具。**游戏剧本、图像、字库、声音、影片及手册需从本机游戏提取。**

准备 Node.js 24、Python 3.12 和 FFmpeg，并将它们加入 PATH。以下命令使用 Windows 上的 Git Bash。将 `WA2_GAME` 改为 Leaf 中文硬盘版的安装目录，其中应包含 `ck-gal.pak`、`script.pak`、`IC/` 和 `grp/`。

```bash
git clone https://github.com/CharAznable98/white-album-2-web.git
cd white-album-2-web
npm ci
python -m pip install Pillow
export WA2_GAME='D:/Games/WHITE ALBUM2'
npm run extract
npm run dev
```

首次提取需要数 GB 磁盘空间。完成后打开终端显示的本地网址。后续启动只需运行 `npm run dev`。

- `npm run test:story` 检查剧情分支和结局。
- `npm run build` 生成可部署的 `dist/`。

## Asset Overlay Workflow

Game assets under `public/` (`assets/`, `data/`, `manual/`, `film/`, `favicon.png`) are gitignored and never committed to this repository.

- `npm run assets:unpack` — Extract `../wa2web-assets.tar.zst` into `public/` (preserves tracked shell files).
- `npm run assets:pack` — Build a deduplicated `../wa2web-assets.tar.zst` archive from `public/` (merges the 6 high-bitrate CRF-16 `film/` streams directly into `assets/movies/*.mp4`, drops their compressed fallbacks, and deduplicates identical files via hardlinks).
- `npm run assets:sync` — Reconstruct `public/` from the live Pages deployment, keeping only Simplified Chinese scripts.
- `npm run assets:verify` — Audit local code references, the manifest and all scenarios. After a build, use `npm run assets:verify -- --live` to also compare `dist/` with the live deployment.

> **Note:** `wa2web-assets.tar.zst` places the 6 high-bitrate CRF-16 movies directly in `assets/movies/` (`59–245 MiB` each) for local development and self-hosted deployments. If deploying to Cloudflare Pages Direct Upload (which enforces a 20 MiB per-file limit), use `npm run assets:sync` instead so fallback `<20 MiB` MP4s and chunked `film/` streams are kept separate.

[剧本与分支条件（含剧透）](docs/FLOW.md) · [云存档](docs/CLOUD.md) · [部署](docs/PAGES.md) · [更新记录](CHANGELOG.md)

原作及游戏素材版权归 Leaf 所有。请使用正版游戏。代码及工具部分采用 [MITNC-1.0](./LICENSE) 许可。
