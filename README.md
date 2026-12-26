# WHITE ALBUM 2 网页版

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)
[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

Forked from [CharAznable98/white-album-2-web](https://github.com/CharAznable98/white-album-2-web).

支持桌面端、移动端与全程游戏手柄游玩，完整收录 IC、CC、Coda、追加故事与两部特典电子小说。本地版本提供简体中文文本并保留原版全程语音，可在「系统设置」中自定义字号、字体、对白不透明度与分角色音量。

## 与原版的主要区别

| 维度 | 原版 (`CharAznable98/white-album-2-web`) | 本分支 (`wa2web`) |
| --- | --- | --- |
| **架构与工程化** | 传统混合式前端结构 | 重构为严格解耦的三层架构 `src/{input,core,output}` + Vue 3 + TypeScript + Vite+（`vp`）；核心剧本虚拟机（`src/core/`）零 DOM、零框架依赖，层边界由脚本自动校验 |
| **全程手柄支持** | 以键鼠 / 触控为主 | 新增 100% 纯手柄操控，覆盖标题页、阅读、分支选择、存档管理、回想画廊与系统设置（含 `npm run test:gamepad` 回归） |
| **体积与分块流媒体打包** | 直接部署未分块原始资源（约 `4.4 GiB` 压缩母版 / `5.1 GiB` 展开资源，超 5 万个零散文件） | 新增非破坏性、配置驱动的 `npm run dist:pack` 流水线（Opus 音频含 `20 kbps` 语音 + AVIF/WebP 图像 + 无损 Gzip 文本分块 + 720p AV1 fMP4 HLS 按需影片与离线自动跳过），总包约 **`1.19 GiB`**（核心 **`40`** 个 20 MiB 不可变分块约 **`773 MiB`**），Service Worker 透明解压缓存 |
| **通用外部宿主集成** | 紧耦合单一部署形态 | 提供 `WA2_EXTERNAL_SW` / `--external-sw`、`__WA2_BEFORE_BOOT__`、`wa2:storage-change` 与 `__WA2_PROFILE__` 钩子，无需修改源码即可接入自定义 Service Worker、鉴权或云存档服务 |
| **范围聚焦与工具链** | 多语种脚本与原版云存档耦合，工具链含额外依赖 | 聚焦简体中文文本（完整保留日语全程语音与 IC / CC / Coda / 追加故事 / 两部特典小说），纯 Node.js / TypeScript 工具链（零 Python 依赖），移除遗留多语种与原版云存档耦合 |
| **秒级无头自动化验证** | 依赖手工或浏览器端验证 | 新增 `npm run test:endings`（数秒内穷举 **22,926** 个可达决策状态，验证全部 **11 个结局 + 2 个跨篇衔接**与 IC → CC → Coda 完整连续通关）、`npm run test:headless`（覆盖全剧本 **71,135 行**与打包流水线）及 `npm run test:gamepad` |

## 界面预览

![标题画面](docs/screenshots/01-title.webp)

| ADV 经典对白与工具栏 | 分支选项界面 |
| --- | --- |
| ![ADV 经典对白](docs/screenshots/02-dialogue.webp) | ![分支选项界面](docs/screenshots/03-choice.webp) |

| 特典电子小说（NVL 全屏阅读） | 回想画廊（CG / 场景 / 音乐 / 影片） |
| --- | --- |
| ![特典电子小说](docs/screenshots/04-novel.webp) | ![回想画廊](docs/screenshots/05-gallery.webp) |

| 存档 / 读档与跨设备备份 | 系统设置与实时阅读预览 |
| --- | --- |
| ![存档与读档](docs/screenshots/06-save-load.webp) | ![系统设置](docs/screenshots/07-settings.webp) |

## 阅读操作

| 操作 | 电脑 | 手机 |
| --- | --- | --- |
| 继续阅读 | 单击、下滚或按空格 | 轻触画面 |
| 查看历史 | B 或滚轮上滚 | 上滑 |
| 隐藏对白 | 右键或 H | 下滑 |
| 打开菜单 | Esc | 点「菜单」 |
| 全屏 | F | 「菜单」→「全屏」 |

手机横屏时，点「···」可展开收起的工具栏。支持全程仅用手柄游玩，更多快捷键与手柄映射见游戏内的「操作说明」。

## 存档与换设备

存档保存在当前浏览器中。请用同一浏览器打开原来的网址继续游玩。

换设备或清除浏览器数据前，可在标题页选择「读档」→「导入与备份」→「跨设备备份与恢复」→「导出全部进度」。在新设备上从同一位置选择「导入整包」。**导入会覆盖当前浏览器中的游戏进度。**

## 架构与测试

- **三层隔离架构 (`src/{input,core,output}`)**：`src/core/` 为零 DOM、零框架的纯 TypeScript 剧本虚拟机与会话引擎（`GameSession`）；`src/input/` 为零框架的键鼠/触控/手柄输入映射层（不依赖 `src/output/`）；`src/output/` 负责 Vue 3 界面、Canvas 舞台、音频与存储适配。边界由 `tools/test_arch_boundaries.mjs` 自动校验。
- **全程手柄操控**：标题页、阅读、分支选择、存档管理、回想画廊与系统设置均支持 100% 纯手柄操作（含 `npm run test:gamepad` 回归验证）。
- **无头全分支与全结局测试**：
  - `npm run test:endings`：秒级无头穷举所有可达分支决策状态，验证全部 **11 个结局卡片 + 2 个跨篇衔接** 及零预置标记的完整三部曲连续通关（IC → CC → Coda）。
  - `npm run test:headless`：运行全部无头单元测试、压缩打包流水线测试与全剧本 71,135 行覆盖校验。
  - `npm test`：执行完整测试与静态类型检查。
- **配置驱动的分块压缩打包 (`npm run dist:pack`)**：支持按 `tools/pack-profiles/*.json`（提供 `gameroom-default`、`high-quality`、`compact-500m` 三档配置）自动裁剪未引用素材并按内容哈希去重，转码为 Opus 音频、AVIF/WebP 图像与 AV1 fMP4 HLS 按需流媒体影片，对文本/JSON 资产进行无损 Gzip 压缩并打包为 20 MiB 不可变分块，由 Service Worker 透明解压与缓存，支持 `--external-sw` 与外部宿主集成（详见 [打包与宿主集成指南](docs/PACKAGING_AND_INTEGRATION.md)）。

## 本地开发

项目使用 Vue 3、TypeScript 和 Vite+（`vp`）。请安装 Node.js 24.11 或更高的 24.x 版本，在项目根目录运行 `npm ci`。游戏资源不随仓库提供，首次启动前请选择一种方式准备 `public/`：

- 已有 `../wa2web-assets.tar.zst`：运行 `npm run assets:unpack`。
- 从线上站点同步：运行 `npm run assets:sync`。

运行 `npm run dev`，打开终端显示的本地网址。

- 直接编辑 `public/data/scripts/root/*.txt`（文本）或 `public/data/scenario/*.json`（场景指令），[更新清单](docs/FLOW.md#修改剧本)后运行 `node tools/check_scenes.mjs` 和 `npm run test:story`。
- `npm run check` 检查格式、代码规范与 Vue 类型；`npm run fmt` 格式化代码。
- `npm run build` 生成常规 `dist/`；`npm run dist:pack` 生成分块压缩部署包（可加 `--dry-run` 或 `--sample`）。

## Reader controls

Right-click hides or restores the dialogue and HUD. The Controls tab can map it to Menu. Wheel up opens history and wheel down advances. Hold Ctrl or the right bumper to skip with unread protection. The left bumper toggles Auto. The HUD and menu retain toggle actions. South always confirms and East backs out. Xbox, PlayStation, Switch and positional prompts change labels only. D-pad Down enters the HUD. In the library, West opens details, bumpers change categories and triggers change pages. Continue resumes Auto. Load opens the latest manual page.

## Asset Overlay Workflow

Game assets under `public/` (`assets/`, `data/`, `manual/`, `favicon.png`) are gitignored and never committed to this repository.

- `npm run assets:unpack` — Extract `../wa2web-assets.tar.zst` into `public/` (preserves tracked shell files).
- `npm run assets:pack` — Archive the direct assets, including `assets/movies/*.mp4`, in `../wa2web-assets.tar.zst`. Identical files share hardlinks.
- `npm run assets:sync` — Reconstruct `public/` from an existing static deployment, keeping only Simplified Chinese scripts.
- `npm run assets:verify` — Audit local code references, the manifest and all scenarios.

`npm run build` copies `public/` into `dist/` without rewriting the manifest. Serve the result on a static host that supports HTTP byte ranges and large files: the six CRF-16 HD movies are 59–245 MiB each. For bandwidth- and file-count-friendly static hosting, use `npm run dist:pack`.

[剧本与分支条件（含剧透）](docs/FLOW.md) · [打包与宿主集成指南](docs/PACKAGING_AND_INTEGRATION.md) · [更新记录](CHANGELOG.md)

原作及游戏素材版权归 Leaf 所有。请使用正版游戏。代码及工具部分采用 [MITNC-1.0](./LICENSE) 许可。
