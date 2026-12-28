<p align="center">
  <a href="https://pi.dev/packages?name=pi-claude-code"><img alt="Pi package catalog" src="https://img.shields.io/badge/Pi-package-58B7FF?style=flat-square"></a>
  <a href="https://www.npmjs.com/package/pi-claude-code"><img alt="npm version" src="https://img.shields.io/npm/v/pi-claude-code?style=flat-square&color=66E3C4"></a>
  <a href="https://www.npmjs.com/package/pi-claude-code"><img alt="npm downloads" src="https://img.shields.io/npm/dm/pi-claude-code?style=flat-square&color=58B7FF"></a>
  <a href="https://github.com/111222333huantong/pi-claude-code/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/111222333huantong/pi-claude-code/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/111222333huantong/pi-claude-code/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-66E3C4?style=flat-square"></a>
  <a href="#兼容性"><img alt="Node.js 22.19+ or 24" src="https://img.shields.io/badge/Node.js-%E2%89%A522.19%20%C2%B7%2024-66E3C4?style=flat-square"></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="https://github.com/111222333huantong/pi-claude-code/blob/main/README.en.md">English</a>
</p>

# pi-claude-code

> 把 Claude Code 的终端观感搬进 Pi，并带上 `/rewind` 检查点：工具卡与折叠、
> rich diff、compact 紧凑模式、两行状态栏和六套主题。不新增内置工具，装完
> `/reload` 即用。

> **这是 TUI 渲染扩展，不是 Claude 订阅 provider。** 同名的
> [`earendil-works/pi-claude-code`](https://github.com/earendil-works/pi-claude-code)
> 负责 Claude Pro/Max 登录转发，与本包无关；本包只改渲染，不发请求、不碰凭据。

<p align="center">
  <a href="https://github.com/user-attachments/assets/6c858000-fdad-43f9-957f-4d0278648498"><img src="./assets/readme/preview.webp" alt="pi-claude-code 终端截图：mascot 启动头、两行状态栏与 fullscreen 回到底部按钮" width="100%"></a>
</p>

<p align="center"><sub>点击封面播放演示视频 · <a href="#安装">安装</a> · <a href="#为什么装它">为什么装它</a> · <a href="#界面预览">更多截图</a> · <a href="#功能">功能</a> · <a href="#配置">配置</a> · <a href="#与同类扩展怎么选">同类对比</a> · <a href="#常见问题">FAQ</a></sub></p>

## 安装

```bash
pi install npm:pi-claude-code

# GitHub
pi install git:github.com/111222333huantong/pi-claude-code
```

安装后执行 `/reload`。

想先试一次、不改 `settings.json`：

```bash
pi -e npm:pi-claude-code
```

手动用 npm 安装：

```bash
npm install pi-claude-code
```

## 为什么装它

- **敢让 agent 改代码**：`/rewind` 在每回合首次 `edit`/`write` 前把文件存进
  shadow git（不动你的 `.git`），可把代码恢复到任一用户回合之前，对话同时截断
  并把原文回填编辑器。这是本包与上游最明显的差异。
- **工具输出不再刷屏**：Read / Bash / Edit / Write 收敛成一行摘要，长输出显示
  `… +N more lines`，单击展开看全量。
- **diff 看得清**：edit / write 行内高亮、左右分栏、自动换行、`⋮ N lines` 省略；
  WSL 与 Windows 路径都按官方语义解析。
- **两种密度**：`on` 宽松卡片、`compact` 紧凑回合视图，`off` 一键还原原生渲染。
- **长会话不卡**：ctx 用量、会话 token、git stats 全部事件驱动缓存，不逐帧扫全
  会话——Pi 跑几个小时也稳定 60fps（上游同型 footer 曾因每帧重扫会话被报 100% CPU）。
- **顺手的小工具**：`/context` 上下文分解、`/loaded` 资源盘点、`@` 引用历史
  session / subagent。

## 界面预览

演示视频见顶部封面。下面按功能细看：

**工具卡与折叠**：一个回合里的 Read / Bash 自动并组，组头报**总耗时**，组内每行报产出
（`12 lines` / `3 matches`），`click to show more` 展开。

<img src="./assets/readme/tool-cards.webp" alt="工具卡分组：Multiple Tools: 4 done · Read×3, Bash×1，逐行折叠摘要" width="100%">

**紧凑模式**：回合结束时一行汇总命令数、文件数、失败数、耗时、tok/s 与 TTFT。

<img src="./assets/readme/compact-mode.webp" alt="compact 模式：Ran 4 commands, read 4 files, 1 failed · 31.9s · 47.2 tok/s · TTFT 2.7s，下方为输入框与两行状态栏" width="100%">

**`/context`**：上下文占用分解，token 与百分比两列贴右，附带缓存命中统计，回车预览选中项。

<p align="center"><img src="./assets/readme/context-dialog.webp" alt="Context Usage 弹框：8 个 part 行，token/百分比右对齐，底部提示 ↑↓ select · Click / Enter to preview · [esc] close" width="70%"></p>

**`/rewind`**：列出最近 20 个用户回合；选「代码+对话」后文件回到该回合开始前，对话截断并把原文回填编辑器（`rewindCodeSnapshots: false` 可关代码快照）。

## 功能

| 功能                  | 说明                                                                            | 入口                                            |
| --------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| Claude Code UI        | 工具摘要、折叠展开、rich edit/write diff，以及`on` / `compact` / `off` 三种模式 | `/ccstyle`                                      |
| 诊断                  | 版本、补丁链顺序、compat 漂移、footer 归属与配置路径                             | `/ccstyle diag`                                 |
| Fullscreen mode       | 工具卡/group 单击展开与收起、预览、hover 高亮、回到底部按钮                 | `--tui-mode fullscreen`（pi 1.5 起默认） |
| 配置面板              | `Essentials`（9 项）+ `Advanced`（点开进原分组收其余）                         | `/ccstyle`                                      |
| 上下文检查            | 查看上下文占用，并预览 System prompt、Memory、Skills、Tools definition 和消息内容 | `/context`                                      |
| 会话回滚              | 回到最近的用户回合之前：文件恢复到回合开始前，对话可截断并回填原文编辑器 | `/rewind` |
| 会话记录浏览          | 全屏浏览完整会话记录，工具输出全展开；对话区有可展开的 `!` 输出时把键让给 pi | `Ctrl+O`                                        |
| Session/Subagent 引用 | 搜索并注入历史 Session 或现有 SubAgent 的有效上下文                             | `@`                                             |
| 资源盘点                  | 动画 mascot 启动头 + Loaded 资源面板，常驻查看命令                                    | `/loaded`                                       |
| 图片粘贴              | Linux 下 Ctrl+V 插入 `[Image N]` 占位符，提交时作为 image 附件发送；文字/图片路径自动降级 | 自动生效；`enableImagePaster: false` 关闭       |
| 状态栏（本 fork）         | 两行 footer：model/ctx/cache/rate/cost/run/mcp/ext + cwd/git，无图标纯文字，主题跟随                | `/statusline`                                   |
| 状态栏（上游）            | 显示：模型、上下文、缓存、费用、本次对话累计 token、git并适配 @narumitw/pi-usage 实时显示额度；git/缓存/token 图标可关 Nerd Font | `/ccstyle`（关掉 `/statusline` 后生效） |
| 主题                  | 随包提供 CC Dark / CC Light / CC Dark HC / CC Light HC / Catppuccin Mocha / Catppuccin Latte 六套主题      | `/settings` → Theme                             |

> 与上游的关系、能力差异见[「与上游的关系」](#与上游的关系)。

`on` / `compact` 两种模式的渲染样例：[默认模式](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/tool-render-examples-default.md) · [紧凑模式](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/tool-render-examples-compact.md)

## 配置

`/ccstyle` 装完即用最顺手——**9 项 Essentials** 在面板第一页，另 11 项常用键收在 `Advanced` 各 tab；其余键仍读值生效但不进面板，全量列表见 [`docs/CONFIG.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/CONFIG.md)。

```jsonc
{
  // Essentials（/ccstyle 第一页，9 项）
  "mode": "on",                      // on / compact / off
  "stickyUserMessage": true,         // 全屏钉住用户消息
  "liveToolPreview": true,           // bash/grep 运行时实时预览
  "showStartupHeader": true,         // 启动头 logo/tips
  "diffViewMode": "auto",            // auto / split / unified
  "diffIndicatorMode": "bars",       // bars / classic / none
  "thinkingLiveSummary": true,       // 折叠两行 + 展开全文
  "footerNerdIcons": "auto",         // nerd / plain / auto
  "footerContextLimit": "window"     // window / compaction / both
}
```

```jsonc
{
  // Advanced（/ccstyle 按 Tab 进对应分组）
  "excludeRenderers": [],
  "scrollButtonMode": "dock",
  "startupSlogan": "",
  "startupSloganColor": "accent",
  "completionBellAfterSec": 0,
  "editDiffCollapsedLines": "auto",
  "diffSplitMinWidth": 120,
  "showRawThinking": false,
  "footerCurrency": "USD",
  "footerCurrencyRate": null,
  "rewindCodeSnapshots": true        // /rewind 的 shadow-git 快照
}
```

> **设计原则**：每个配置都意味着一次"让用户替设计者做决定"。本扩展的目标是
> **开箱即用的 Claude Code 体验**——9 项 Essentials 覆盖 95% 场景，11 项常用键留在
> Advanced，其余键仍读值生效但不进面板，全量说明见 `docs/CONFIG.md`。

> `thinkingLiveSummary: true` 是新的文档模式：折叠只显示状态 + 最新一句正文，展开直接给全文，
> 原文不会被摘要替换；provider 的 `**Section title**` 会作为文档小节保留。
> 设为 `false` 回到旧版 raw preview（`thinkingExpandedMaxLines` 只在这个模式下生效；
> `showRawThinking` 仅为兼容保留，文档模式始终显示完整原文）。
> 折叠默认只显示状态行（OpenCode 式），不预览正文；把 `thinkingSummaryLimit` 设为 1+ 才会在状态行下预览最新 N 行原文。
> 状态词用 text、当前小节与正文用 muted、
> 左侧竖线用 dim，与工具卡的标题/正文/树线层级一致，全程不斜体。
> 竖线 `│` 与工具卡树线同列，正文与工具卡标题/展开节正文同列。
> 展开态保留同一条淡竖线；折叠态只有状态行，鼠标悬停时的 `expand` / `collapse`
> 内联在状态行末尾，hover 时提示提亮，整块都可点击。

本 fork 状态栏走独立文件 `~/.pi/agent/statusline.json`（`/statusline` 开关，`/ccstyle` Features 页亦可切）。保存后自动生效；`/statusline worktree on|off` 可立即切换 L2 的 worktree 段：

```js
{
  "enabled": true,       // 总闸；false 时回退上游 footer（再关则 Pi 原生 footer）
  "showWorktree": true   // L2 是否显示 wt <name>
}
```

> [!TIP]
> **全屏模式**：展开态 diff 默认最多 2000 行，末尾给 `… N more diff lines · click to render all`，再点一次才全量。Input/Output 超行时末行给 `… +N more lines`，单击看全量，再击收起。
> 拖选复制默认走 clean copy：工具树线（`├ └ │ ↳`）、代码框和展开提示不进剪贴板；`/ccstyle` → UI 页的 `Clean copy` 可关。

> [!NOTE]
> **Mermaid 渲染**：`markdown.mermaid` 建议设 `final`（`/settings`），避免流式逐帧重绘。

## 本地开发

```bash
./test.sh            # macOS/Linux，需要 node 和 pi
./test.bat           # Windows，经 Git Bash 运行 test.sh
pi -e .              # 只跑一次，不改 settings.json
```

## 兼容性

- Node.js `>=22.19.0`（CI 覆盖 22.19 + 24.x），Pi `^1.5.1`（用到了 1.5.x 的
  注入式按键提示、`messageTypes` 与 `ctx.ui.custom({ blocked })`）

## 与其他 UI 扩展共存

与 `pi-open-tui` / `pi-ui-extension` 等会 patch 同一批 assistant/tool 组件的扩展
**不建议同装**：后加载者会顶掉先加载者的 patch（`Symbol.for` 全局槽位），表现
为一方的渲染静默失效。装了多个 UI 包发现本扩展「不生效」时，先跑 `/ccstyle diag`
看 patch 归属；要回 ccstyle 风格 `/ccstyle off` 再 `/ccstyle on`（或直接卸掉另一个 UI）。
本包与上游 `pi-cc-extensions` / `pi-claude-code-tui` 也不能同装（见 FAQ）。

## 常见问题

**能和上游 `pi-cc-extensions` 或 `pi-claude-code-tui` 同时装吗？**
不能。它们 patch 同一批渲染组件，同屏会互相覆盖。本包已包含上游功能，只装这一个。

**能和 `pi-open-tui` / `pi-ui-extension` 一起装吗？**
不建议，理由同上（见「与其他 UI 扩展共存」）。

**状态栏的 ⚡ 标记是什么意思？**
上下文用量进入 auto-compact 阈值（`contextWindow − reserveTokens`）的 90% 以内，
提示下一次压缩即将到来。

**工具输出默认折叠，能一直展开吗？**
单击卡片即可展开；想永久放宽可在 `/ccstyle` → UI 页调大
`expandedInputMaxLines` / `expandedOutputMaxLines`。

**fullscreen 怎么开？**
`pi --tui-mode fullscreen`（pi 1.5 起默认）；去掉参数即回普通模式。

**状态栏没出现？**
先 `/statusline on` 再 `/reload`。若同时启用了上游 footer，需要在 `/ccstyle`
Features 页关掉 `enableCustomFooter`——两者互斥。

**长回复时 CPU 占用高、滚动卡顿？**
Pi 1.x 每个 token 都会重跑整段 Markdown 的 lex/wrap（1.5 起复用渲染槽位，整段重算仍在）。本扩展默认把它合并到约 10fps
（`streamThrottleMs: 100`）；想更跟手可调到 `50`，想更省 CPU 调到 `150`/`250`，
设 `0` 则恢复逐 token 重绘。

**Windows / WSL 有什么注意点？**
`write` 走 Pi 官方路径解析，WSL 的 `/mnt/c/...` 会写到对应的 C 盘目录；
Linux 上扩展接管 Ctrl+V（`[Image N]` + image 附件）；Windows/macOS 用 Pi 原生 Ctrl+V（插入路径）。

**升级后不适应，怎么退回原生？**
`/ccstyle off` 立即还原生渲染；配置在 `~/.pi/agent/pi-cc-extensions.json`，
删掉即恢复默认。

## 推荐搭配

| 扩展                                     | 用途                                             |
| ---------------------------------------- | ------------------------------------------------ |
| `npm:@arhen/pi-core-subagent`            | 并行 SubAgent、依赖图调度与工作树隔离（无底部常驻面板） |
| `npm:@tintinweb/pi-tasks`                | Claude Code 风格任务跟踪与协调                   |
| `npm:pi-mcp-adapter`                     | 按需发现 MCP 工具，减少上下文占用                |
| `npm:pi-web-access`                      | 网页搜索、URL 抓取、GitHub 克隆、PDF/视频解析    |
| `npm:@narumitw/pi-usage`                 | 查看当前账号用量（Codex / Copilot / OpenRouter） |
| `npm:@juicesharp/rpiv-ask-user-question` | 模型拿不准时向你提问的选择题面板                 |

> **与 `@arhen/pi-core-subagent` 同屏**：`subagent` 派生调用保留对方自带的计划图渲染（人名标题，无 UUID）；`subagent_status/result/await/reply/steer/cancel` 走本包工具卡（`runId` 短 ID + 人名 taskId）。对方的 live widget 在编辑器上方、`/subagents peek` 按需查看，无底部常驻面板。注意：`@tintinweb/pi-tasks` 的 `TaskExecute` 只认 tintinweb 私有 RPC，换 arhen 后降级（任务跟踪照常，派发改口头指令）。用户中断（esc）的工具等待会收敛为 dim 色 `Operation aborted`，不再复读原文。

## 与上游的关系

本包 fork 自 [`minuque/pi-cc-extensions`](https://github.com/minuque/pi-cc-extensions)（MIT）。
上游的渲染能力都在；本 fork 额外维护下列部分，2.0 的重构与性能工作也只发生在这里。

| 能力 | 本包 `pi-claude-code` | 上游 `pi-cc-extensions` |
| --- | --- | --- |
| 代码回滚 | `/rewind` shadow-git 快照 + 对话截断 | 无 |
| 状态栏 | 两行纯文本 `/statusline`，独立 `~/.pi/agent/statusline.json` | 单行样式，走 `/ccstyle` |
| 主题 | 6 套（CC 4 套 + Catppuccin Mocha / Latte） | 4 套 CC 主题 |
| 精简 | 已删表格复制、mermaid 方言增强、OSC8 路径链接，交给 pi 原生 | 仍包含 |

两者 patch 同一批渲染组件，**不能同装**；详见[「与其他 UI 扩展共存」](#与其他-ui-扩展共存)。

## 与同类扩展怎么选

| 你想要 | 建议 |
| --- | --- |
| Claude Code 风格 + `/rewind` 代码/对话回滚 + 双行状态栏 | 本包 |
| 更全的综合 TUI（顶栏、输入框、环境识别、复制按钮） | `pi-open-tui` |
| 只想要 Claude Code 风格工具行和 rich diff | `pi-claude-code-ui` |
| 只想要多风格工具行、静默模式、项目级配置 | `pi-compact-tools` |

本包只做渲染与检查点，不新增内置工具，也不改变 Pi 的工具权限模型。

## 参与

问题与想法走 issue 模板或直接开 PR；开发约定见 [`CONTRIBUTING.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/CONTRIBUTING.md)，
安全问题请走[私密报告](https://github.com/111222333huantong/pi-claude-code/blob/main/SECURITY.md)。

## 致谢

- Rich diff 改编自 [`MasuRii/pi-tool-display`](https://github.com/MasuRii/pi-tool-display)（MIT）；详见 [`extensions/renderer/tool/diff/ATTRIBUTION.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/extensions/renderer/tool/diff/ATTRIBUTION.md)。
- 启动头 mascot 与 Loaded 盘点移植自 [`timvdhoorn/cc-my-pi`](https://github.com/timvdhoorn/cc-my-pi)（MIT），其灵感来自 [`Phoobobo/pi-claude-code-tui`](https://github.com/Phoobobo/pi-claude-code-tui)（MIT）。

## 许可证

[MIT](https://github.com/111222333huantong/pi-claude-code/blob/main/LICENSE) © minuque（fork 续注见 LICENSE）
