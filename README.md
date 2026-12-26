# WHITE ALBUM 2 网页版

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)
[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

在浏览器里，从黄昏的屋顶读到飘雪的终章。收录 **IC、CC、Coda、追加故事与两部特典电子小说**，提供简体中文文本与日语原声。支持桌面和移动浏览器，也可以全程用手柄游玩。

本项目基于 [CharAznable98/white-album-2-web](https://github.com/CharAznable98/white-album-2-web) 开发。原作 *WHITE ALBUM 2* 由 Leaf / AQUAPLUS 制作。**仓库不含游戏资源，请使用正版游戏。**

![雪中的标题画面，左下角可进入章节选择、手册和操作说明](docs/screenshots/01-title.webp)

## 与原版的主要区别

相较于上游网页版，本分支着重还原 PC 版的阅读体验，并补齐手柄操作、路线收集和场景回放。

- **冬雪界面**　用原版 `sys_00000` 和 `sys_00001` 叠出半透明冰晶丝带。角色名位于左上弧线，描边对白按整行翻页，右下角工具栏悬浮显示。对白框定高，Chrome 在 1280×720、150% 字号下实测逐字显示时布局位移为 **0 px**。
- **阅读与操作**　自动阅读会等当前台词的语音播完，注音（Ruby）随正文逐字展开。键鼠、触摸和手柄都可操作分支、存读档、回想与设置。用手柄上下左右移动焦点时，系统按控件在屏幕上的位置选择目标。
- **存档与设置**　存读档、章节进度和系统设置共用冬雪磨砂面板。每页 3×2 张存档卡片，缩略图保留当时的背景和立绘。设置分为阅读与显示、文字与播放、声音、操作四页，可实时预览对白和小说排版，也能单独调整各角色的音量。
- **路线与回想**　章节选择显示各篇进度。路线图记录走过的分支，**11 个结局**在达成前隐藏名称，有对应记录时可直接跳回相关分支。回想中的「场景回放」只开放已读场景，退出后返回回想，不改写主线存档或进度。
- **音乐室**　按编号搜索曲目，支持上一首、下一首、暂停、继续和停止。双段曲目从前奏衔接到循环，播放栏分别显示两段的进度与时长。

## 界面预览

**IC · 黄昏的屋顶**

![雪菜在屋顶说话，冰晶对白框下方是无边框工具栏](docs/screenshots/02-dialogue.webp)

| 分支选择 | 路线图与结局收集 |
| --- | --- |
| ![教室里的两项选择，当前选项以金色标出](docs/screenshots/03-choice.webp) | ![已走过的分支与隐藏未达成名称的结局清单](docs/screenshots/04-journey.webp) |
| **存档与读档** | **系统设置与实时预览** |
| ![六格手动存档，五个存档显示舞台合成缩略图](docs/screenshots/06-save-load.webp) | ![四页系统设置中的字号、行距和对白预览](docs/screenshots/07-settings.webp) |
| **回想 · 音乐室** | **操作说明 · 手柄** |
| ![曲目搜索结果与循环段播放控制栏](docs/screenshots/05-gallery.webp) | ![触摸阅读提示与手柄按键说明](docs/screenshots/08-controls.webp) |

## 阅读操作

| 操作 | 键盘与鼠标 | 触摸 | 手柄（Xbox 提示） |
| --- | --- | --- | --- |
| 继续或确认 | 单击、下滚、空格或回车 | 轻触 | A |
| 查看历史 | 上滚或 B | 上滑 | ↑ 或 X |
| 隐藏或恢复界面 | 右键或 H | 下滑 | Y |
| 自动阅读 | A | 点「自动」 | LB |
| 快进 | 按住 Ctrl | 点「跳过」 | 按住 RB |
| 打开菜单 | Esc | 点「菜单」 | Start |

快进默认保护未读剧情。按 **F1** 查看操作说明。右键可改为打开菜单。手机横屏时，点「···」展开工具栏。

手柄用十字键或左摇杆移动焦点，阅读时按 ↓ 进入工具栏。可切换 Xbox、PlayStation、Switch 或方位提示，确认和返回始终对应下方键和右侧键。

## 存档与换设备

存档保存在当前浏览器中。手动存档的合成缩略图单独保存在 IndexedDB，不随进度整包导出。误删存档可在「最近删除」中恢复，恢复失败会回滚。其他标签页替换进度后，旧页面会阻止冲突写入。

换设备或清除浏览器数据前，进入「读档」→「导入与备份」→「跨设备备份与恢复」，选择「导出全部进度」。在新设备上从同一位置选择「导入整包」。**导入会覆盖目标浏览器中的游戏进度。**

## 本地开发

使用 Node.js 24.11 或更高的 24.x 版本，在仓库根目录运行 `npm ci`。首次启动前，任选一种方式准备 `public/` 下的资源。

- 有 `../wa2web-assets.tar.zst` 时，运行 `npm run assets:unpack`，保留仓库跟踪的应用文件。
- 有可用的静态部署时，运行 `npm run assets:sync` 同步资源。同步所得的压缩资源可用于游玩，重新转码和部分测试需要原始素材。

运行 `npm run dev`，打开终端显示的网址。`npm run assets:verify` 检查资源引用，`npm run assets:pack` 将本地资源归档。修改文本或场景指令后，请先[更新剧本清单](docs/FLOW.md#修改剧本)，再运行 `npm run check:scenes` 和 `npm run test:story`。

## 架构与测试

项目使用 TypeScript、Vue 3 和 Vite+。`src/input` 将键鼠、触摸和手柄输入映射为操作，`src/core` 用纯 TypeScript 执行剧本和管理会话，不依赖 DOM 或框架。`src/output` 负责 Vue 界面、Canvas 舞台、音视频和存储。[架构检查](tools/test_arch_boundaries.mjs) 约束三层依赖方向。

| 命令 | 验证范围 |
| --- | --- |
| `npm run test:headless` | 无头会话、打包流程及[全剧本覆盖](tests/headless/full-game-coverage.test.ts)，目标为 182 个有效剧本、71,135 行台词，另核对 5 个空占位脚本 |
| `npm run test:endings` | 穷举 22,926 个可达决策状态，核对 11 个结局、两处跨篇衔接和 IC → CC → Coda 连续通关 |
| `npm run test:gamepad` | 浏览器中的手柄操作回归 |
| `npm test` | 无头测试、架构边界、类型检查及剧本、存储和演出回归 |
| `npm run fmt` / `npm run check` | 格式化 / 检查格式、代码规范与 Vue 类型 |

## 构建与播放优化

`npm run build` 将应用和原样复制的资源输出到 `dist/`。部署时请启用 HTTP 字节范围请求。`npm run dist:pack` 生成分块部署包，可先加 `-- --dry-run` 查看计划，或用 `-- --sample` 构建样包。

- **冷启动**　标题、对白框和 IC 开场素材单独打包，图像与音频分块，每块的目标上限为 4 MiB。从标题到首句对白无需下载默认 20 MiB 的常规媒体块。
- **缓存与恢复**　内置 Service Worker 最多并发下载 3 个块，按部署路径隔离清理范围，离线重启后可复用版本匹配的索引。资源请求带 `?wa2-retry=1` 时重新下载整块，校验大小和哈希后替换损坏缓存。
- **音频与演出**　背景音乐和音效共用一个 LRU 缓存，语音使用独立缓存，命中时更新最近使用顺序。浏览器需要 WASM 解码时复用 Worker。开启「减少动效」仍会等待剧本指定的音频。
- **按需播放**　分块包使用 Opus 音频、AVIF / WebP 图像和无损 gzip 文本。AV1 影片通过 HLS 按需播放，浏览器不支持时优先选用可用的兼容版本，没有替代版本时提示并跳过。

外部宿主可用 `--external-sw` 接管资源请求，通过 `__WA2_BEFORE_BOOT__`、`wa2:storage-change` 与 `__WA2_PROFILE__` 接入云存档。详见[打包与宿主集成指南](docs/PACKAGING_AND_INTEGRATION.md)。

[剧本与分支条件（含剧透）](docs/FLOW.md) · [更新记录](CHANGELOG.md)

原作及游戏素材版权归 Leaf / AQUAPLUS 等权利人所有。代码及工具采用 [MITNC-1.0](./LICENSE) 许可。
