# Vendored 第三方台账

本包是拼装型扩展：fork 基座 + 多处移植 + npm 依赖。本文件是唯一真相源。
同步流程：上游有更新时，按条目 `Pinned` 取 diff，只合上游改动，
`Local delta` 原样保留；**没记在这里的差异就是 bug**——要么补记，要么删掉。

考证方式：文件头注释 + `git remote` + GitHub API / npm registry 实测
（2026-09-16）。凡 API 查不到的一律标“未 pin”，不猜。

## 0. Fork 基座

- **Upstream**: <https://github.com/minuque/pi-cc-extensions>（`git remote upstream` 可验证）
- **License**: MIT（见根目录 `LICENSE`：`Copyright (c) 2026 minuque` + fork 续注）
- **关系**：全仓 fork；`origin` = `111222333huantong/pi-claude-code`。
  上游同步以 merge 方式进行（如 `8f1ac5d merge upstream/main 0d6f162`；
  2026-10-14 merge `upstream/main 281d23f`（v1.0.3），本包升版 1.1.0；
  2026-10-23 merge `upstream/main 6519fad`（v1.0.9）；
  2026-10-29 merge `upstream/main 90957cd`（v1.0.12），本包升版 1.4.0；
  2026-11-07 merge `upstream/main 5e3ef6b`（v1.0.16），本包升版 1.6.0）。
- **Local delta**（fork 后自有部分，持续增长）：状态栏、后续全部改动由本 fork 维护
  （README 已声明）。1.1.0 合并要点见本文件 §8。

## 1. `extensions/renderer/tool/diff/` — rich diff

- **Upstream**: <https://github.com/MasuRii/pi-tool-display>
- **License**: MIT（上游 LICENSE 全文转引自
  `extensions/renderer/tool/diff/ATTRIBUTION.md`）
- **Pinned**: commit `91cef7580078371f8dc49a8607222807ad6a424d`（见 ATTRIBUTION.md）
- **Local delta**（与上游同源 LCS 分叉后各自演进，本包领先侧）：
  1. 折叠态更严的矩阵预算（`MAX_COLLAPSED_...=200_000`，上游只有 4000 行/1M 两档）
  2. 只 highlight/render 显示上限前缀（上游全量算完再截断）
  3. pending 预览 mtime 文件缓存 + `context.state` 指纹缓存（上游即算即用）
  4. `hovered` 进缓存键、`writeCollapsedLimit==0` 的创建摘要行、live 配置
  5. 2026-09：手写 LCS → JsDiff `structuredPatch`（`diff@^9`，见 §5）；
     上游与本包旧版是同一份 LCS，两边都没修，此条上游没有
- **Mutual exclusion**：不要同时装 `pi-tool-display`。撞 `write` 工具名时
  `installWriteOverride` 内 `hasExternalWriteOwner` 检测到非 builtin 来源会让位，
  但同屏双渲染仍属误配置。

## 2. `extensions/feature/shell/` — mascot / Loaded / spinner / quiet-startup

- **Upstream**: <https://github.com/timvdhoorn/cc-my-pi>（`extensions/claude-header/`、
  `extensions/spinner.ts`、`extensions/pi-agent-settings.ts` 等）
- **License**: MIT（各文件头均有 `Ported from cc-my-pi ... (MIT, Tim van den Hoorn)`）
- **Pinned**: `98ad3fc`（v1.4.3）。2026-10-29 按文件级移植吸收 `5c0d05d`（v1.4.1）→
  `98ad3fc` 的相关修复：`ef749f0`（git-info 轮询在 `ExtensionContext` 失效后自停，
  嵌入式会话 `dispose()` 不发 `session_shutdown`）、`e4af1d6`（延迟安装器吞掉
  stale-ctx 异常，并在 switch/fork/tree/shutdown 前取消）、`ea9559c`（延迟 header
  安装取消）。`6bcedcb`（thinking 跨工具分组保留）本 fork 无对应实现——
  `grouping.ts` 的 `isIgnorable` 只跳空 assistant 组件，不搬 thinking，
  不适用。

- **涉及文件**：`mascot.ts`、`loaded-stats.ts`、`startup-header.ts`、
  `quiet-startup.ts`、`spinner-color.ts`、`spinner-settings.ts`、
  `spinner-shimmer.ts`、`spinner-ticker.ts`、`spinner-verbs.ts`、
  `assistant-paragraphs.ts`（`renderer/`，仅取 DottedParagraph 打点部分）
- **Local delta**：
  1. `startup-header`：布局、去渐变、右侧原生 hints 栏为本包原创（文件头声明）
  2. `assistant-paragraphs`：只搬打点呈现，数学切段/Thinking 段/拷贝链接不搬
     （本包数学走 Pi 原生，thinking 走 compact-thinking 体系）
  3. `spinner-ticker` 上游链条：`ticker.ts` 本身脱胎于 FammasMaz `pi-cc-tools`
     （文件头 `Tim van den Hoorn / FammasMaz`）；本包另加共享 90/16ms 双 ticker、
     代际防抖（只在 `session_start` 领代际，避开 Pi project-trust 预检实例）、
     `_resetTicker` 测试钩子
  4. 本轮另加（上游没有）：`LAST_TEXT` 语义早已存在于 Loader 补丁；
     `refreshIfIdle` 语义系按其 `refresh-coordinator.ts`（13 行 Semaphore）
     用 20 行无 `effect` 依赖重写，非复制
- **Mutual exclusion**：不要同时装 `npm:pi-claude-code-tui`
 （Phoobobo 原版；mascot 概念源头，见下条）。

## 3. mascot 概念源头（灵感，非代码）

- **Upstream**: <https://github.com/Phoobobo/pi-claude-code-tui>（cc-my-pi 经由此获得灵感，
  本包文件头如实转引 `(MIT, Phoobobo)`）
- **关系**：无代码复制；mascot 逐帧字形为 cc-my-pi 原创（plan 031），本包再移植。
- **Mutual exclusion**：同上条，不与原版同装（都会渲染启动头）。

## 4. `extensions/feature/compact-thinking.ts` — 内联 fork

- **Upstream 注称**: `pi-compact-thinking`，MIT，
  `https://github.com/tifandotme/pi-extensions/tree/master/packages/pi-compact-thinking`
  （见文件头 1–2 行）
- **Pinned**：未 pin——2026-09-16 实测该 monorepo `master` 的 `packages/` 下
  **已无此包名**（现存 `pi-preferred-thinking` 等 13 个，无 `pi-compact-thinking`），
  疑更名或删除。
- **状态（2026-11-16 定谳）**：**FORKED**。本地 delta 已远超上游形态
  （文档模式/`thinking-document.ts`/增量构建器/`patchRegistry` 所有权/与
  `compact-mode` 的 `CompactThinkingController` 查询面），上游包在原仓消失，
  没有可跟随的基线，不再做同步尝试。如后继包出现且值得回归，另开条目记录。
- **Local delta**（已大幅改写）：三级 LRU 缓存、`duration` 落盘持久化、
  `patchRegistry` 所有权管理、`CompactThinkingController` 只读查询面
  （供 `renderer/compact-mode` 复用，不建第二套计时器）。
- **Local delta（thinking 呈现）**：文档模式以 reasoning 原文为唯一真源，
  `thinking-document.ts` 只建立 section 索引（provider 的 `**Section title**` / Markdown
  标题 / 空行段落），折叠态显示状态 + 最新正文行，展开态直接渲染完整文档，
  provider 标题、段落、列表和代码块原样保留。
  对应配置 `thinkingLiveSummary`（默认 on；off 回到旧版 raw preview）、
  `thinkingSummaryLimit`（默认 0，0 = 仅状态行；>0 = 折叠态预览最新 N 行）、`thinkingExpandedMaxLines`
  （仅旧版 raw preview 生效）、`thinkingDocumentMaxLines`（默认 0 = 全文；
  大于 0 时展开态只保留尾部窗口）。`showRawThinking` 保留兼容。
  `**Bold**` 标题只在块边界成立：文档开头或空行/围栏之后，且后面是空行/结束；
  `**Lead**\n正文` 视为一个段落。引用式链接定义触发整篇渲染回退。
  纯文本折行按 `Intl.Segmenter` 字素簇切分。
  增量构建器只重解析最后一个 section；展开渲染按 section 对象身份缓存标题/正文/
  padding，并按 run 保存稳定前缀行数组，流式时只截断/重建最后一段。
  `bench:thinking` 含折叠/展开 120 帧、重结构文档首屏展开指标。
- **Summary streaming 增量优化**：纯摘要函数在
  `extensions/feature/thinking-summary.ts`，按 run 的状态机在
  `extensions/feature/thinking-summary-stream.ts`；provider 标题按新增行扫描，
  动画 tick 只重算标题，不再每帧全量重建 content tree。
  回归基准：`npm run bench:thinking`。文档模式不再依赖摘要流，保留该模块供旧路径与单测。

## 5. npm 运行时依赖（非 vendored，但合规相关）

| 包 | 版本 | License | 用途 |
|---|---|---|---|
| `diff`（JsDiff） | `^9.0.0` | BSD-3-Clause（`node_modules` 实测） | 2026-09 引入，write overwrite Myers；用法抄 `cc-tools` 30 行 `parseDiff`，非复制 |
| `@shikijs/cli` | `^4.0.2` | MIT（`node_modules` 实测 4.4.1） | diff 代码高亮 |

## 6. 思路参考（无代码复制，只记结论，防后人重复考证）

- `cc-tools`（FammasMaz，<https://github.com/FammasMaz/pi-cc-tools>，API 实测存在）：
  `structuredPatch("", "", old, new, "", "", {context:3})` + 同步 FNV `hashText`
  做缓存键；`xxhash-wasm` 只做行锚 ID，**不要**为缓存引入（异步 WASM 太重）。
- `pi-pretty`（`@heyhuynhgiabuu/pi-pretty@0.6.29`，MIT，registry 实测）：
  `utils/tool-metrics.ts` 移植自其 `src/tools/metrics.ts`，`details` 键名
  （`__prettyElapsedMs`/`__prettyOutputChars`）故意保持一致以便对账。
- `@narumitw/pi-usage`（MIT，registry 实测 0.60.8）：状态栏“按优先级逐段剔除”
  思想（`statusline/render.ts:fitSegments`）。
- `kreeger/pi-statusbar`（MIT，API 实测存在）：状态栏范式参考
  （render 只读快照 + 后台单飞行轮询），无代码复制。
- 上游 `pi-tool-display` 的 `pending-diff-preview.ts` BOM/换行归一更严谨，
  本包未搬（待办，见 §7）。

## 7. 互操作适配（协议兼容，非 vendored）

`tintinweb` 系（`@tintinweb/pi-tasks` 私有 RPC、`agent_id` 17 位）与 `arhen`
系（`@arhen/pi-core-subagent`、`runId` 短 ID）两套 subagent 协议：
`names.ts`、`reference/agent-titles.ts`、`default-mode.ts` 的 Task 标题分支
是本包原创的兼容垫片，不复制对方代码。对方升级协议时只改这三处。

## 8. 1.1.0 合并记录（2026-10-14，`upstream/main 281d23f` v1.0.3）

- **基线**：`e43e004`（v0.8.71）→ 上游 154 个提交（1.0.0/1.0.1/1.0.2/1.0.3）
  + 本地 58 个提交，一次 merge 合入，无 rebase。
- **以上游为准**：tool 层拆分（tool-state/tool-io/mcp-title/ask-user-question/
  ccstyle-tool/codemode）、default 补丁拆分、footer 体系（footer*.ts/token-rate/
  git-stats/mcp-chip）、compact 分组折叠树、粘性条/视口修复、show-more-hint
  并入 names.ts（本包 `show-more-hint.ts` + `key-hints.ts` 的旧改已由上游独立实现，
  删模块，`key-hints.ts` 因 panel/working-message 仍用而保留）。
- **本地保留并适配**：statusline（与上游 footer 互斥，见 `extensions/index.ts`）、
  working-message（verb shimmer/耐心阈值/响铃 + 向 token-rate 喂数）、
  compact-thinking Markdown 展开 + tail-window（适配上游 string-key 状态模型）、
  context 健康分级（+上游真实计账/[copy]）、bash live 预览（title 计数 +
  tail 体 + group glance 行）、write 流式头 + 预告片（迁入 ccstyle-tool）、
  P3 三段式标题、 Esc 双件套、image/clipboard 粘贴、/loaded、agent-titles、
  失败分类（failureSummaryText 接入折叠行 + dim）、halted 语义（detail 行；
  title ○ 待后续）、queued 静态点、MCP 人性化（无显式标题时）/真实名（单卡传入时）。
- **改名跟进**：`inputClip` → `toolLabelClip`（normalize 兼容旧键；配置面板/测试同步）；
  配置文件迁 `claude-code-style.json` → `pi-cc-extensions.json`（自动迁移旧文件）。
- **依赖**：`@earendil-works/*` devDeps `^0.85.1` → `^1.2.0`（对齐宿主 Pi；
  peer 保持上游的 `*`）；`jiti` 进 dependencies（上游）；`diff`/`pi-paster` 保留。
- **版本**：`pi-claude-code` 0.10.0 → 1.1.0（上游 1.0.x 基线 + 本 fork 功能）。
- **已知延后**：700ms 最小可读窗口/排队 Waiting 行/head-tail 成功输出截断
  （旧架构特性，新架构下的移植为独立任务）；`tests/tool-visual-state.test.ts`
  已瘦身为失败分类 + gutter/宽度用例；`pending-dot`/`pending-animation-perf`
  呼吸类断言跟随新架构重写。
- **环境注记**：git-stats 系 9 个用例需 git 提交身份（CI/本地无 identity 时红，
  上游同样；`GIT_AUTHOR_*`/`GIT_COMMITTER_*` 置位即绿）。

## 9. 1.3.0 合并记录（2026-10-22，`upstream/main 3c60b72`，v1.0.8+）

- **基线**：`184fa85`（v1.0.4）→ 上游 42 个提交（v1.0.5–v1.0.8 及之后修复）；
  本地 1.2.0 分支一次 merge 合入，无 rebase。
- **以上游为准**：主题 token 重构（`fg/canvas/blueBright/...`，`cc-dark`/`cc-light`
  重写）、`expandedCardBackground` 与 `dimThinkingText` 配置删除（展开卡改按工具
  状态取 `TOOL_CARD_BG_SLOT`）、工具输入统一走 `muted` payload、footer 芯片布局
  默认值（`model/context/cache/rate/cost/pi-usage` + `cwd/git`）、
  `scrollButtonMode`、`enableMarkdownEnhance`、`enableEditorPrefix`、
  compact 成员外置/展开面板跨消息合一、codemode 折叠摘要、mouse/scroll 修复、
  `recordProviderUsage(final)` 与 `message_end` 定格、toolcall_delta 计数。
- **本地保留并适配**：statusline（仍走独立 `statusline.json`，与上游 footer 互斥）、
  启动头/mascot/`/loaded`、working-message verb shimmer + stalled + 响铃、
  compact-thinking tail-window、Esc 双件套、图片/剪贴板粘贴、`/context`、
  `diffPalette=claude`、路径 OSC8（标题路径不着色）、P3 三段式标题、
  bash live 预览、Catppuccin 两套主题（已迁移到上游新 token 结构）。
- **合并适配**：`pathSummary.main` 改为只留标题（路径值交给渲染层截断）；
  ccstyle 标题宽度计算改用实际路径宽度，避免 detail 被行尾硬截断成半截；
  working-message 合并重复的 `tool_execution_start` handler（token 暂停与
  activeTools 计数同处）；主题测试允许 `export` 直接写 hex。
- **合并后修复**：上游 prompt-editor 直接替换编辑器插槽，覆盖 pi-paster 与
  working-row；spinner 被重新嵌回输入框边框，粘贴编辑器也会被顶掉。改为
  editor factory 渲染包装层后，spinner 回到输入框上方，两者共存。
- **版本**：`pi-claude-code` 1.2.0 → 1.3.0（上游 1.0.8+ 基线 + 本 fork 功能）。
- **环境注记**：git-stats 系用例仍需 git 提交身份；`statusline-git-config`
  轮询用例在慢机上放宽了变更等待窗口。

## 10. 1.0.9 合并记录（2026-10-23，`upstream/main 6519fad`）

- **基线**：`3c60b72`（v1.0.8+）→ `6519fad`（v1.0.9），3 个上游提交
  （#81 `/ccstyle` 输入框前缀切换冻结修复、编辑器插槽 reset 后不再写回过期工厂、
  版本号）。
- **以上游为准**：`/ccstyle` 面板打开期间不再替换 editor 插槽；面板关闭后才
  `applyPromptEditor`/`clearPromptEditor`。`releasePromptEditor` 发现 Pi 已把插槽
  重置回占据前工厂时只清状态，不重复写回。
- **本地适配**：fork 的 prompt-editor 渲染包装层保留（不回到上游的直接替换
  `PromptEditor`），否则会再次覆盖 pi-paster/working-row。每次安装创建独立
  factory 并固定其 base，避免再次安装时 `previousEditorFactory` 指向外层 wrapper
  形成递归；`decorateEditor` 加幂等标记，外层再次包装不会叠加 `❯`。
- **测试**：移植上游 `ccstyle-panel-editor-prefix.test.ts` 与 prompt-editor
  reset/重复安装用例；面板导航改为向上回绕到 UI 页最后一项（本 fork 设置项更多）。
- **结果**：`npm run lint`、`npm run typecheck`、`npm test` 全绿（694/694）。

## 11. 1.4.0 合并记录（2026-10-29，`upstream/main 90957cd` v1.0.12）

- **基线**：`6519fad`（v1.0.9）→ `90957cd`（v1.0.12），37 个上游提交。主线：
  子代理完成通知渲染（#77）、`excludeRenderers` 决定 Agent 渲染、会话空闲收尾、
  `/context` 用量数字列贴右、diff 分段高亮与 omission 高亮重置（#90）、
  write 覆盖层交回官方路径解析（WSL `/mnt/<drive>/` 不再落影子树）。
- **以上游为准**：`default-mode` 删除 `DEDICATED_RENDERER_TOOLS`，Agent 是否走
  ccstyle 只看 `excludeRenderers`；分组用 `groupItems` 判断「至少两项」，一个通知
  组件可包含多个 agent；`settleReplayedRound` 更名 `settleIdleRound`（按会话空闲
  收尾，回放/重建后不再停在 Running）；diff 高亮按 omission 分段缓存。
- **本地保留**：frame 弹框（标题嵌框 + health 行）、P3 三段式标题、OSC8 路径、
  spinner/shimmer、statusline、`elapsedMs` 计时（`write-execution` 走官方写路径，
  外层仍包 `noteElapsed()`）、8 位短 `agent_id` 回落（§7 垫片；上游两处按全 ID
  断言的新用例改回短 ID 口径）、`formatTokens` 紧凑口径（`36k`，上游 `35.5k`）。
- **合并适配**：`/context` 沿用 fork 的 `frameHeader`/`frameRow` 几何，把上游右对齐
  数字列折进 `frameRow` 内容预算（`inner - 3` gap、`inner - 2` pad）；4 个上游新
  用例按 frame 几何改写断言（顶边嵌标题、`│ ›` 选中行、`%  │` 收尾）。
- **合并后修复**：`createCodeLineHighlighter` 外层对未注册条目回 `line` 而非 `""`
  ——渲染期物化的 omission 是新对象，否则 `⋮ N lines` 的计数被清空。
- **版本**：`pi-claude-code` 1.3.0 → 1.4.0。
- **结果**：`npm run lint`、`npm run typecheck`、`npm test` 全绿
  （785 例：784 过 / 1 跳过）。

## 12. 1.6.0 合并记录（2026-11-07，`upstream/main 5e3ef6b` v1.0.16）

- **基线**：`90957cd`（v1.0.12）→ `5e3ef6b`（v1.0.16），38 个上游提交
  （含三个 PR merge）。本地 127 个提交，一次 merge 合入，无 rebase。
- **以上游为准**：footer 会话累计 token 芯片（`footerSessionTokens` 默认关，
  新 `session-tokens.ts`）、CC Dark HC / CC Light HC 主题、运行中工具展开
  Input/Output（`ExpandedToolIoView.footer` 支持取值函数）、compact 收尾等活干完
  （`endRequest` / `roundHasLiveWork` / `retryDeferredFinalize`）、同一条消息
  流式期间不拆回合、已收尾回合的外露行排到摘要行下、工具组子卡首行只剩图标时
  丢弃空行、贴底展开视口保持跟随、写前快照 abort 检查、Agent 摘要组件自渲染；
  v1.0.16 另加 Ctrl+O 全屏会话记录浏览（`transcript-mode` / `transcript-scope`）、
  token 芯片跟随 Nerd Font 开关、diff 加减色统一取 `success`/`error`，
  并修运行中空白输出不再显示 Done、pending tool 空窗不提前 Ran for。
- **本地保留**：compact 拆分文件（`compact-summary/card/tool-lines/live`）不动，
  上游状态机改动折回 `compact-mode.ts`；`subscribeTicker` 共享时钟保留，仅把
  `roundTickNeeded` / `retryDeferredFinalize` 接进 tick。
  pending diff 预告片与 bash live 尾预览优先于通用运行中视图；耗时口径、
  `renderRunningCollapsedResult` 的 show-more 锚点与短 `agent_id` 不变。
- **合并适配**：`completedPreviewLines` 同时映射到旧 raw preview 与文档模式
  折叠正文（活动态仍用 `previewLines` / `thinkingSummaryLimit`）；
  `buildNumberInputSubmenu` 同时支持 `auto`（edit 折叠）与 `follow`（完成态预览）；
  Agent 摘要保留 fork 的 tok/s + TTFT 尾段，由 `summaryTail` 交给组件自渲染。
- **测试**：保留 fork 对 `format-utils` / `show-more-hint` / `render-cache` /
  `subagent-notification-fixtures` 的补充用例；上游删除的低收益用例不恢复。
- **版本**：`pi-claude-code` 1.5.0 → 1.6.0。
- **结果**：`npm run lint`（0 error）、`npm run typecheck`、`npm test` 全绿
  （928 例：927 过 / 1 跳过）。

## 13. 1.7.0 合并记录（2026-11-16，`upstream/main 1c3a426` v1.0.17–v1.0.20）

- **基线**：`90957cd`（v1.0.12）→ `1c3a426`（v1.0.20），跨 1.0.13–1.0.20
  四个上游版本一次追上。中间 1.0.17–1.0.19 已随 `7b084ad` 合入；本次补
  1.0.20 六个提交（compact 外层工具封口、agent-summary 完成时刻带日期、
  展开面板行内容判缓存、README/CHANGELOG/版本号）。
- **以上游为准**：`formatClockTime` → `formatTimestamp`（带 M/D 日期），
  fork 的 `summaryTail` 跟随改名；compact 摘要段 `outerSealed` 状态机、
  `outerFirst` 摘要行前移、`samePaintedLines` 逐行判等原样收下。
- **本地保留**：compact 抽离文件结构不动——上游塞回 `compact-mode.ts` 的
  `styleCompactThinkingText` / `animateCompactThinkingText` /
  `formatThoughtDuration` / `messageStopStatus` / `buildMessagesSummary` 等
  函数块冲突时取 HEAD（函数仍在 `compact-summary.ts`），仅把
  `samePaintedLines` 同款修复补进 `compact-card.ts`；agent-summary
  `index.ts` 取 HEAD（fork 的 tok/s + TTFT 已由 `summaryTail` 收口）。
- **冲突取舍**：`CHANGELOG.md` / `package.json` / `package-lock.json`
  取 ours（fork 包名版本、fork 变更记录），上游对应内容已折进本条目。
- **本地新特性（随版发布，非上游）**：`compaction-progress.ts`（压缩状态行
  进度条 + 压缩卡 `X → Y · −Z%` 回填）、statusline ctx 用量事件驱动缓存 +
  provider usage 漏报修正，`enableCompactionProgress` 默认开。
- **版本**：`pi-claude-code` 1.6.1 → 1.7.0。
- **结果**：`npm run typecheck`、`npm test` 全绿（962 例：961 过 / 1 跳过）。
- **口径备查**：pi 1.5 起 Anthropic message threads / Codex WebSocket 只发增量
  payload，但 `sessionManager.buildSessionProjection()` 仍是全量本地投影
  （官方 API，见 `docs/extensions.md` ctx.getContextUsage），statusline ctx
  估算与 `/context` 分解口径不受影响，不用跟。

## 待办

- [x] §2 pin 一个 cc-my-pi 版本（2026-10-29 pin `98ad3fc` v1.4.3）
- [x] §4 找到 `pi-compact-thinking` 后继或宣告 FORKED（2026-11-16 已宣告 FORKED）
- [x] §6 上游 pending BOM/换行归一可选抄入（2026-09-16 P2.3 已做：BOM 去除 + CRLF 经
  `splitWriteContentLines` 归一 + `~` 展开 + `realpath` 工作区逃逸检查，见
  `extensions/renderer/tool/diff/pending-preview.ts`）

## 14. 合并记录（`upstream/main 9a0ecdd` v1.0.21）

- **基线**：`1c3a426`（v1.0.20）→ `9a0ecdd`（v1.0.21），3 个提交
  （`0428c70` Markdown 表格整表复制、`9ffa572`/`ae0e2a2` 边界与默认关闭修复）。
- **收进**：`extensions/renderer/table-copy.ts`（fullscreen 助手正文表格
  TSV/CSV/Markdown 整表复制 + hover 高亮）；`enableTableCopy` 配置键
  （上游默认关）；3 个上游测试文件（~870 行）。
- **与本 fork 精简的协调**：`enableTableCopy` 进 `DEPRECATED_CONFIG_KEYS`
  并在面板 `Advanced · Features` 分组保留开关；`formatConfigStatus` 不展示。
- **类型垫片**：上游用 `MarkdownMessageType` / `MarkdownTransformerOptions`
  （pi ≥1.5.x 运行时支持 custom/summary/changelog 消息类型，1.5.2 类型声明
  未导出）→ 新增 `extensions/utils/pi-type-compat.ts` 本地别名；
  `table-copy.ts` 的 `noteSource` 签名相应放宽，`registerMarkdownTransformer`
  第二参维持 `@ts-expect-error`。
- **冲突取舍**：`package.json` / `package-lock.json` / `CHANGELOG.md` /
  `README.md` 取 ours（fork 包名/版本、Essentials/Advanced 文档结构），
  上游功能描述折进 CHANGELOG 合并条目；`config.ts` 保 fork 的
  Essentials/Advanced 精简状态输出；`markdown-enhance.ts` 取 HEAD
  （`installCodeBlockBox` + 链式 transformer，上游的独立
  `transformMarkdown`/`MARKDOWN_ENHANCE_MESSAGE_TYPES` 已等价存在）。
- **结果**：`npm run typecheck`、`npm test` 全绿（1027 例，含上游 49 个
  table-copy/edge-case 新测试）。

## 15. 合并记录（`upstream/main cbe1470` v1.0.22–v1.0.24）

- **基线**：`9a0ecdd`（v1.0.21）→ `cbe1470`（v1.0.24），20 个上游提交；
  合并前本地有 174 个 fork 独有提交。三方预演有 16 个内容冲突。
- **收进**：隐藏工具从 `/context` 工具定义与系统提示预览中剔除；Git 统计加
  `--no-optional-locks` 并改用 `diff-index`；表格复制的 press/reflow、选区、失焦
  hover 边界；compact 收尾的真实 TUI 重绘和 `agent_end` 立即定稿；输入框前缀的
  鼠标 hit-testing 修复。相应上游测试一并保留。
- **适配 fork**：保留本地 `/ccstyle` progressive-disclosure 配置、statusline 和
  footer 币种功能、包名与 1.8.0 版本线、README/渲染样例及 compact 拆分架构；
  prompt editor 保留 editor-factory 链，仅以临时调整 padding 的方式吸收鼠标修复。
- **类型垫片**：表格复制 `noteSource` 继续接受本地 `MarkdownMessageType`，与
  combined markdown transformer 的 custom/summary 消息来源兼容。
- **回归测试**：补隐藏工具过滤、Git index 不被刷新、prompt 前缀点击定位；上游
  新增 `tests/table-copy-review.test.ts` 与 compact 收尾测试完整保留。
- **版本与文档**：本次只同步上游代码，不改 fork 的 package version；上游版本记录
  收在本节，fork 对外变更仍由后续 fork release 的 CHANGELOG 记录。
- **结果**：`npm run ci` 通过（1060 过 / 1 跳过）；`npm run test:golden` 通过
  （37/37）。compact 完结态 golden 更新为 `agent_end` 后立即收拢的布局。

## 16. 合并记录（`upstream/main 8f29d2f` v1.0.25）

- **基线**：`b1d3a13`（v1.0.24 合并后）→ `8f29d2f`（v1.0.25），4 个上游提交
  （`c3c5be1` 冻结 TUI 修复 + 两个版本/文档提交 + PR #113 merge）。
- **收进**：`restoreOfficialScrollToEnd` 在未打过补丁的冻结 headless TUI
  （如 pi-web 0.21+）上改为安全 no-op，不再因写只读对象抛错；`teardownToolMouseInteraction`
  的还原链包进 `try/finally`，任一还原步骤失败也会清空缓存的 TUI 引用与 patch
  所有权，同进程重复 install/teardown 不再泄漏。相应上游测试保留：
  `tests/mouse-interaction.test.ts` 的冻结 TUI 跨会话用例、
  `tests/mouse-scroll.test.ts` 的 no-op 用例。
- **适配 fork**：两处源码自动合并，无需改写（fork 的 `scroll.ts` 仅注释与上游一致）；
  `tests/mouse-interaction.test.ts` 只取上游新增的 `teardownToolMouseInteraction`
  导入，不搬上游已不再使用的 `scheduleSessionRender` / `TOOL_MOUSE_DISABLE`。
- **冲突取舍**：`package.json` / `package-lock.json` / `CHANGELOG.md` 取 ours
  （fork 包名、1.8.0 版本线、fork 变更记录结构）；上游 1.0.25 说明收在本节。
- **版本与文档**：本次只同步上游代码，不改 fork 的 package version。
- **结果**：`npm run ci` 通过（1062 过 / 1 跳过）；`npm run test:golden` 通过
  （37/37）。

## 17. 合并记录（`upstream/main 41431d8` v1.0.26–v1.0.27）

- **基线**：`8f29d2f`（v1.0.25）→ `41431d8`（v1.0.27），10 个上游提交。
- **收进**：`git-stats.ts` 重写为 `spawn` + 自管超时/取消（`runProcess`），超时与
  abort 都会整树终止子进程（Windows `taskkill /PID <pid> /T /F`，POSIX 负 pid
  `SIGKILL`），不再残留孤儿 git 进程；慢查询退避（≥1s 的查询按 30x 时长退避，
  夹在 10s–5min 并加 ±20% 抖动），干净工作区在 working 模式跳过 numstat；
  慢查询后 `refreshGitIndex` 刷新索引缓存；footer 轮询改带抖动的 `setTimeout`
  自调度；订阅标记改 `isUsingSubscription`（`kimi-coding` 或 OAuth 且 provider
  声明 `auth.oauth.isSubscription`）。相应上游测试（`footer.test.ts` /
  `footer-git-stats*.test.ts`）全部保留。
- **冲突取舍**：`default-mode.ts` 取 ours——fork 2.0.0 已删除
  `ToolExecutionComponent` 原型补丁路径（`installGlobalToolRendering` /
  `syncToolShell`），上游 #107 的懒挂载重入守卫（`shellGuard`）落在本 fork 已不存在的
  代码里；`package.json` / `package-lock.json` / `CHANGELOG.md` 取 ours
  （fork 包名、2.0.0 版本线、fork 变更记录结构）。
- **适配 fork**：`footer.ts` 保留 fork 的 footer-currency / pi-usage / statusline
  互斥实现，仅合入上游的 `isUsingSubscription`、抖动 timer 与 `refreshGitIndex`
  回调；`git-stats.ts` 取上游版本并补 `env: gitProbeEnv()`，保留 fork 1.9.0 的
  `GIT_OPTIONAL_LOCKS=0` / `GIT_TERMINAL_PROMPT=0` 加固（`utils/git-exec.ts` 仍供
  statusline 等探针使用）。
- **版本与文档**：本次只同步上游代码，不改 fork 的 package version。
- **结果**：`npm run lint`、`npm run typecheck` 通过；`npm test` 1066 过 /
  1 跳过 / 0 失败。

## 18. 合并记录（`upstream/main d8136b1` v1.0.28）

- **基线**：`41431d8`（v1.0.27）→ `d8136b1`（v1.0.28），3 个上游提交：
  `58cb46c` 缓存 codemode / ask_user_question 折叠后的 settled 输出（#117）、
  `f68b039` compact 跳过惰性容器 children 读取并防重入（#118）、`d8136b1` 版本号。
- **收进**：codemode 与 ask_user_question 的折叠态结果组件按 width / hover /
  settled 状态缓存整行输出，展开态与运行中照旧重算；`component-tree.ts` 的
  `walkComponentTree` 跳过 `isHoldingBack === true` 的惰性容器，不再触发其
  `children` getter；compact 在容器 `children` 读取期间加 `WeakSet` 重入守卫，
  `children` getter 同步重入 `updateContent` 时不再栈溢出，惰性容器解除阻塞后经
  microtask 补挂尾行/重绘。
- **适配 fork 拆分架构**：#118 原先落在单文件 `compact-mode.ts`；本 fork 已拆成
  `compact-mode` / `compact-round-engine` / `compact-round-tail` /
  `compact-round-view` / `compact-state`，故新增
  `extensions/renderer/compact-container.ts` 承载共享 `childrenReadGuard` 与
  `ContainerLookup`（`found` / `deferred` / `missing`）容器查找/摘除；
  `compact-round-engine.ts` 承接 `deferredRounds` 与 microtask flush 状态机，
  `compact-round-tail.ts`、`compact-round-view.ts` 改用安全的容器状态读取并
  在 deferred 时调度延后重绘。
- **冲突取舍**：`extensions/renderer/compact-mode.ts` 取 ours（只剩补丁装配），
  `CHANGELOG.md` / `package.json` / `package-lock.json` 取 ours（fork 包名、
  2.0.0 版本线、fork 变更记录结构）；上游 1.0.28 说明收在本节。
- **测试**：上游新增的 `tests/compact-mode.test.ts`（惰性容器/microtask 重挂、
  children getter 重入不栈溢出）、`tests/ask-user-question-render.test.ts`、
  `tests/codemode-render.test.ts` 用例全部保留并通过。
- **版本与文档**：本次只同步上游代码，不改 fork 的 package version。
- **结果**：`npm run ci` 通过（1088 过 / 1 跳过 / 0 失败）；
  `npm run test:golden` 通过（37/37）。

## 19. Pi 1.12.0 兼容复查（2026-12-28，本 fork 2.1.0）

- **范围**：devDependencies 的 `@earendil-works/pi-{ai,coding-agent,tui}` 从
  `^1.10.0` 升到 `^1.12.0`，`scripts/upstream-drift-baseline.json` 基线从
  `v1.10.0` 刷到 `v1.12.0`；peerDependencies 仍保持 `*`。
- **漂移文件复查**：
  1. `tool-execution.ts`：新增 `selfLines` 自渲染缓存（`contentLines` 引用未变时
     复用上次输出）与 `hideComponent` 清理。本 fork 走公开 `registerToolRenderer`，
     不直接依赖该字段；卡片组件输入不变时输出稳定即可吃到缓存。
  2. `markdown.ts`：新增 `resolveLink` / `showLinkUrls`，相对路径链接改为纯文本；
     本 fork 的 `code-block.ts` 只对围栏行做后处理，测试通过。
  3. `tui.ts`：`Container` 改为 `ChildLines` 缓存（`renderChildLines` /
     `joinLines` / `getRenderedChildLines`），`isPlainContainer` 用
     `component.render === containerRender` 判断。`transcript-gutter` 的实例级
     `render` 包装会退出零拷贝快速路径，但正确性由 `sameLines` 兜底；测试通过。
     后续 2.2.0 计划给 wrapper 加单槽 identity memo。
- **结果**：本仓 1.12.0 下 `npm run ci` 通过（1088 过 / 1 跳过 / 0 失败）、
  `npm run test:golden` 通过（37/37）、`npm run bench:check` perf gate ok；
  `npm run drift:check` 退出码 0。另：`jiti` 仅测试使用，已从 `dependencies`
  移到 `devDependencies`。
