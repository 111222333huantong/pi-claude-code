# Changelog

本文件记录本 fork（`pi-claude-code`）的对外变化。上游合并记录见
[`docs/VENDOR.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/VENDOR.md)。

## [Unreleased]

### 文档

- **README 首屏优化**：中英文 README 顶部加入可点击的演示封面、快捷导航与 CI /
  License 徽章，把安装步骤提到前面；新增社交分享预览图
  `assets/readme/social-preview.png`。

## [2.1.0] — 2026-12-28

### 新功能

- **状态栏用量信息**：L1 在 ctx 后增加最近一条 assistant 的缓存命中率（≥80% green）与
  输出速率（`avg`/`live` + TTFT，受 `footerTokenRate` / `footerTokenRateMode` /
  `footerTokenRateTtft` 控制）；读数来自 `collectUsage` 增量缓存，不新增全分支扫描。

### 重构

- **Runtime 生命周期分层**：新增 SessionScope / FactoryScope owner 层，
  esc-steer / 双 Esc 清除、working-message、footer 组件、statusline ticker 与
  配置去抖的定时器/事件统一登记释放，`/reload` 后不再逐次累积。

### 兼容与修复

- **Pi 1.12.0 验证**：`npm run ci`（1088 过 / 1 跳过 / 0 失败）、`test:golden`
  （37/37）与 `bench:check` 在 1.12.0 下全部通过；`drift:check` 基线升至
  v1.12.0，覆盖 `tool-execution` 自渲染缓存、`markdown` 链接解析与 `tui`
  `ChildLines` 缓存的复查结论。
- **合并上游 v1.0.26–v1.0.28**：Git 查询超时整树终止与慢仓库轮询退避（#115）、
  慢查询后刷新 Git 索引缓存、订阅标记改按 OAuth 鉴权判断、codemode /
  ask_user_question settled 折叠缓存（#117）、compact 跳过惰性容器 children
  读取并加防重入守卫（#118）。
- **上游漂移巡检**：新增 `npm run drift:check` / `drift:update`，按 `PATCH_BETS`
  对上游押注文件做哈希巡检；新增 `npm run test:windows` 子集脚本。

### 文档与打包

- **首屏定位重排**：把 `/rewind` 检查点提到首位，补 `pi -e npm:pi-claude-code`
  试用命令与同类扩展选择表；同步英文 README 与 npm 描述。
- **npm 页面链接修复**：README/CHANGELOG 中未随包发布的文档链接改为 GitHub
  绝对地址；`files` 去重；`jiti` 仅测试使用，移至 `devDependencies`。
- **测试环境固定 truecolor**：新增 `tests/helpers/truecolor-env.ts`，避免
  `TERM=dumb` 或空 `COLORTERM` 环境下颜色断言降级误报。

## [2.0.0] — 2026-12-17

### 重构

- **工具渲染改走公开 API**：删除旧 `ToolExecutionComponent` 原型补丁路径
  （`isPublicToolRendererTool`、3 个环境开关、`publicPath` 分支），所有 ccstyle
  工具卡统一由公开 `registerToolRenderer` 解析器接管；`renderShell` 恒为
  `"self"`，展开卡片的底色与 1 格内边距由 `ccstyle-tool.ts` 用公开 `Box` 补齐。
  `installDefaultMode` 只保留所有权 token 与 shutdown 清理动画。
- **compact 模式拆分**：原 1,837 行 `compact-mode.ts` 拆为
  `compact-mode.ts`（补丁装配）、`compact-state.ts`（模块级组件状态）、
  `compact-round-state.ts`（纯回合查询）、`compact-round-engine.ts`（回合状态机）、
  `compact-round-tail.ts`（尾行管理）、`compact-round-view.ts`（回合视图）。

### 兼容

- 兼容 pi 1.10.0：regular 整页补丁改挂 `prepareFrame`（`applyLineResets` 保留为
  1.9 及更早的回退路径）；`render` 返回类型按上游 `readonly string[]` 放宽；
  codemode 代码摘要着色适配新的整行底色输出。
- `/ccstyle diag` 的 `main screen` 行按实际挂点报告
  `installed (prepareFrame)` 或 `installed (applyLineResets)`。

### 修复

- **公开 Renderer 展开态**：`show more` 点击后卡片不再收起。鼠标路径改用
  `resolveToolIoView()`，优先读 `resultRendererComponent`，回退到渲染状态中的
  展开视图。
- **`/rewind` 跨回合恢复**：一次回滚覆盖所选回合到当前叶子的全部写入，按路径
  去重并取首次触碰内容作为基线；恢复前先写入
  `~/.pi/agent/rewind/<project>/backups/` 并保留最近 10 份，备份失败即中止。
- **`/rewind` 不完整回滚**：快照缺失、冲突或全部跳过时不再自动截断对话；
  执行前确认影响面，回滚前复查会话叶子，仅 `complete` 时导航。
- **多实例快照互相覆盖**：新增项目级 `state.lock`（30 秒陈旧回收），每次
  `loadState()` 重新读盘，并发捕获与恢复串行化。
- **配置损坏警告丢失**：`lastConfigLoadError` 的声明早于 `config` 常量初始化，
  警告能正常显示；配置解析失败仍回退 `mode: "on"`。

### 性能

- **大文件覆盖写 Diff**：折叠预览只跑一次 Myers 同时产出差异与增删计数，
  `+/-` 行数不再二次计算；超过 15ms 或 512 处编辑时降级为
  `old → new lines · large rewrite`。1,500 行全量覆盖 421.1ms → 15.1ms。
- **shadow git 维护移出工具路径**：ref 删除合并为单次 `update-ref --stdin`
  事务，`reflog expire` 与 `gc` 改为去抖 2s 的后台单飞任务（最小间隔 30s）。
  65 回合场景第 51–65 段 P95 104.25ms → 17.81ms。
- **流式节流**：高吞吐时改为 40ms 固定节奏 + 30 帧进入 / 10 帧退出滞回，
  不再逐帧直通。5ms 间隔 200 帧的下游更新 168 → 11 次。
- **`Ctrl+O` 浏览层**：新增内容签名与整屏行缓存，纯滚动只做视口切片；
  50k 行滚动 P95 3.289ms → 0.007ms，滚动帧子组件渲染 0 次。
- **状态栏启动**：删掉 `session_start` 里的前置 Git 采集，轮询立即拍成为唯一
  一次启动采集；`full` 档 6 → 3 个子进程，`branch` 档 2 → 1。

### 文档

- 新增 [`docs/OPTIMIZATION-PLAN.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/OPTIMIZATION-PLAN.md)：问题清单、
  逐项基准与实施结果、验收指标。
- `diffIndicatorMode` 枚举修正为 `bars / classic / none`；Essentials 更正为 9 项。

## [2.0.0-rc.1] — 2026-12-13

### 新功能

- **`/rewind` 代码快照**：每回合第一次 `edit`/`write` 前把文件内容存进 shadow
  git（`~/.pi/agent/rewind/`，每项目保留 50 回合、单文件 8MB 上限）。菜单新增
  “代码+对话 / 仅代码 / 仅对话 / 从此重新总结”；`rewindCodeSnapshots: false`
  可关闭。bash 命令造成的改动不在快照范围内。

### 精简

- **`/ccstyle` 收敛为 20 项 / 7 个 tab**：面板改用显式白名单
  `PANEL_VISIBLE_KEYS`，空分组不再显示；Thinking、Footer 两个 tab 保留各 1–2 个
  长期有用的键。其余键仍读值生效，全量键表见新增的
  [`docs/CONFIG.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/CONFIG.md)。
- README 配置示例从全量键压缩为 Essentials + Advanced 两段，减少误导。

### 界面

- `/ccstyle` 排版重做：7 个 tab 去掉 `Advanced · ` 前缀并完整显示，活动 tab
  用 accent 色；tab 栏与值列右对齐到同一列，活动 tab 右侧显示当前项位置
  （如 `1/9`）；选中行整行铺 `selectedBg` 底色，选中值显示为 `‹ on ›`；
  9 项 Essentials 一屏放下；列表内重复的按键提示和 `(2/9)` 行移除，页脚
  只留一条短提示。
- 面板内描述文案改指向 Diff tab，不再出现“下方”这类失效指引。

## [1.9.0] — 2026-12-13

### 新功能

- **`/rewind` 会话回滚**：列出最近 20 个用户回合，选中后把会话树截断到该
  回合之前，并把原文回填编辑器可改再发。只回滚对话，不做代码快照
  （shadow-git 在 2.0）；图片附件不会随预填恢复。

### 精简

- 删除 table-copy 整表复制（默认关）：`renderer/table-copy.ts` 与 4 个测试文件。
- 删除 mermaid 方言 markdown 增强：改用 pi 1.9 原生 `lovely-mermaid`；移除
  `grok-mermaid` 依赖与 `enableMarkdownEnhance`。
- 删除路径 OSC8 超链接：pi 原生按 `terminal.hyperlinks` 处理；移除
  `enablePathHyperlinks`。
- 图片粘贴：删除 535 行 `pi-paster` 扩展栈，改为约 190 行自研 Linux
  paster（OpenCode 式 `[Image N]` 占位符 + 提交时挂 image 附件）；
  Windows/macOS 使用 pi 原生 Ctrl+V（插入路径）。保留 `enableImagePaster` 开关。
- 净减约 2.0k 生产 LOC、3.0k 测试 LOC；测试 1000 项全绿，golden 37 项不变。

### 性能

- 工具结果行包装（折叠 `↳` 与展开内嵌）加按宽度缓存：pi 1.6+ 在内容变化
  （打字/流式）时会丢弃整树布局缓存，原先每帧重跑 `truncateToWidth`
  （逐字符解析 ANSI）。长会话实测打字帧 CPU 6.1x 下降（1811ms → 298ms /
  400 键），`truncateToWidth` 自身 1245ms → 91ms。新增
  `tests/tool-result-render-cache.test.ts`。

### 修复

- git 探针加固（footer/statusline）：2–3s 超时后 `SIGKILL`，并设
  `GIT_OPTIONAL_LOCKS=0` / `GIT_TERMINAL_PROMPT=0`，避免超时残留 git 进程
  或抢索引锁（上游 #115 同类问题）。新增 `extensions/utils/git-exec.ts`
  与 `tests/git-exec.test.ts`。
- footer `sub` 标记改为按 OAuth 登录判定：OpenAI/xAI 走 API key 计费时
  不再误标（上游 #114）；Claude Pro/Max 等 OAuth 订阅能正确显示。
- 粘性用户消息的零宽标记改为复制数组后追加，遵循 pi 1.6+ render 只读
  契约，不再原地修改缓存中的行数组。新增
  `tests/sticky-prompt-markers.test.ts`。
- 删除无消费者的 `scrollStepLines` 配置键：面板/诊断/README 同步移除，
  Essentials 11 → 10；滚轮步进交给 pi 原生 `fullscreenWheelScrollLines`。

## [1.8.0] — 2026-11-18

本轮：上游 v1.0.21 合并 + 生态调研对标 UX/精简专项。

本轮改动来自对 Codex / Grok Build / opencode / Claude Code 四家 TUI 源码
（locode `tui-harness-study.md`，2026-07）与 pi 生态竞品的调研对标；
第三、四轮补 UX/性能专项。

### 新功能

- **撞 patch 主动检测**：装了补丁但 `updateContent` 链顶层不是我们命名的
  包装器时，session_start 主动 notify 提示「另一个 UI 扩展压在最外层」，
  不必等用户发现渲染不对才跑 `/ccstyle diag`。
- **statusline ctx 芯片附 compact 距离预估**：阈值已知且未触发时追加
  `~Nk left`（距 auto-compact 剩余 token），对齐 opencode #32926 /
  OpenHands #16170 的 ambient-context-pressure 趋势。
- **statusline `gitPolling` 三档**（`full`/`branch`/`off`）：`branch` 只读
  分支名（轻量 `git branch --show-current`），`off` 完全停轮询——Windows
  多 worktree 或 git 进程敏感场景的降级档（pi-powerline-footer #57 同口径）。
  `/statusline git full|branch|off` 切换，立即写配置、下一会话生效。

### 重大精简（progressive disclosure）

- **`/ccstyle` 面板重构为两层**：`Essentials`（11 项装完必须看一眼的）+
  `Advanced`（点开进原 6 分组收剩余 63 项）。新手不被 74 项配置墙吓退；
  调研依据 NN/g progressive-disclosure + CodeRabbit settings 教训 + lazygit
  "think hard before adding options" VISION。
- **`DEPRECATED_CONFIG_KEYS` 集合**（config.ts 新导出）：45 个键标注为
  "隐藏但保留读"——仍 normalize 生效（不破坏老配置），但从面板、
  `formatConfigStatus`、文档中消失。Terraform/GitLab deprecation 模式：
  功能冻结、配置兼容，2.x 可考虑移除 normalize。
- **`formatConfigStatus` 收敛**：从 ~60 项输出缩到 17 项——只列
  Essentials + Advanced 可见键 + `reduceAnimations` 运行时状态。

### 新功能（续）

- **上游合并 v1.0.21**：Markdown 表格整表复制 TSV/CSV/Markdown（`enableTableCopy`，
  默认关，Advanced · Features 可开）+ 复制边界/hover 交互收紧（上游 #102）。
- **`/undo` 命令**：回滚最近一次 `write` 工具调用的文件改动——恢复快照时
  已存的旧内容；write 新建的文件按删除处理（快照语义：write 前不存在）。
  快照沿用 write override 的写前捕获（`absolutePath` + `capturedAt` 补记）。
  只覆盖 `write`：`edit` 走官方内置工具无快照，旧会话也无快照——不可回滚
  时如实告知而非静默失败。

### UX 微调

- **`footerNerdIcons` 新增 `auto` 档**（默认）：Ghostty/WezTerm/Kitty 等内置
  Nerd Symbols 的终端用 nerd 图标，其余回 plain——不再有终端显示豆腐块
  （`has-nerd-font` 白名单方案；`NERD_FONT=1|0` env 可覆盖）。
- **`reduceAnimations` 动效总闸**（prefers-reduced-motion 终端等价，对齐
  Crush `reduce_animations` / opencode `tui.animations`）：`true` 或
  `CCSTYLE_REDUCE_ANIMATIONS=1` 时收敛 mascot 启动动画、thinking 帧循环、
  compaction 进度条为静态文本/跳帧——vestibular 敏感用户、SSH 慢链路、
  不想为动画付 CPU 的场景。

- compat 漂移提示附可行动路径（「/ccstyle diag 查看 / /ccstyle off 回退」），
  对齐 hermes error-surface 的「what happened + what to do」模式。
- session-reference 未找到/读取失败提示附原因猜测与建议
  （删了 or compact 掉了；换一个 @-reference）。
- 启动 tips 池 5 → 10 条：补 Ctrl+O 浏览、`/loaded`、`/statusline git branch`、
  图片粘贴、`/ccstyle diag`。

### 修复

- **compact 回合 settle watchdog**：`agent_settled` 后回合仍挂 Running
  （live work 滞留 endRequest、丢帧等）时，2s 后幂等重试 `endRound`，
  对齐 Codex「权威终态 settle + watchdog 兜底」模式。
- **statusline 配置监听 generation guard**：debounce 竞态下旧定时器
  不得覆盖新代写入的配置。

### 工程

- **补丁押注清单**（`compat/pi-internals.ts` `PATCH_BETS`）：每条补丁登记
  依赖的上游文件/成员/首次验证版本，`/ccstyle diag` 输出；升级 pi 时按
  source 字段 git diff 上游即可预判漂移，不用等运行时告警。
  `tool-mouse` / `main-screen-do-render` 两条已补上游动向注解
  （pi PR #11598 虚拟化、#11968 renderCache 跨帧）。
- `/ccstyle diag` 增补：assistant 链归属判定（`foreign wrapper detected`）、
  已知互斥清单补 pi-diff、`## Patch bets` 段。
- 新增 `tests/patch-bets-and-foreign.test.ts`（5 项）：押注覆盖、
  `isOwnPatch`、外部 wrapper 三态判定。
- 新增 `docs/STREAMING-STABLE-TAIL.md`：流式 markdown stable/tail 二分
  的调研结论、上游 API 缺口与可直接发的 issue 草案。
- 新增 `docs/UPSTREAM-DRIFT-WATCH.md`：pi 虚拟化/O(viewport) 两个进行
  中的 PR 对押注面的影响、Codex scroll-region 路线的 xterm.js 兼容性
  教训、resize reflow 与 difftastic 的评估结论。

## 1.7.1 — 2026-11-16

### 修复

- README.en.md 有一处 1.7.0 合并时留下的冲突标记（`>>>>>>> upstream/main`），
  已清。
- custom footer 的会话统计改事件驱动失效（`message_end` / `tool_execution_end` /
  `session_compact` / `agent_end` / `turn_end`），长会话不再每秒空扫全部分支
  （上游 issue #80 的防御性修复，statusline 在 1.7.0 已同款）。

### 显示

- statusline ctx 芯片在用量进入 auto-compact 阈值 90% 内时亮 `⚡` 标记，
  阈值复用 `contextWindow − reserveTokens`（含 model override 解析）。
- `/context` 新增一行压缩历史摘要：`
  2 compactions · last 141k → 3k (−97%) · 26s · threshold`，非 TUI 模式进
  notify，TUI 模式在 cache 行下多一行。
- `/ccstyle diag` 的 Compatibility 段补「已知互斥扩展」提示（pi-open-tui /
  pi-ui-extension 同 patch assistant+tool render，后加载者赢）。

### 工程

- `package.json` 加 `pi.changelogPath`（1.5 起的升级提示会读到本包的 CHANGELOG）。
- README/README.en 加 Node 24 支持说明、「与其他 UI 扩展共存」一节、⚡ 标记 FAQ。
- `docs/VENDOR.md`：`pi-compact-thinking` 正式宣告 FORKED（原仓已删除，
  本地 delta 远超上游形态）；补记 Anthropic message threads 不影响本地
  `buildSessionProjection` 口径。
- 清掉全部 biome warning（unused imports / params / template-curly 抑制）。

## 1.7.0 — 2026-11-16

### 新功能

- compact 压缩状态行升级：原生 `Compacting context...` 改为时间渐近进度条
  （14 格，上限 95% 不定格）+ 已用时长；预期耗时取上一次实际压缩耗时
  （缺省 30s，钳 5–120s），压缩由 `session_compact` 收口。新增
  `enableCompactionProgress` 开关（默认开），`/ccstyle` → Features 可关。
- 压缩卡标题升级：`Compacted from X tokens` → `Compacted from X → Y · −Z%`，
  `after` 取 LLM usage 实测 + 本地估算；`tokensBefore` 偏小（provider usage
  漏报）时用 `messagesToSummarize` 的本地累加值让「X → Y」自洽。

### 修复

- swe-2 等 provider 的 `usage` 只报增量不报累计导致 ctx 用量芯片读数偏小：
  自报值低于 `buildSessionProjection` + `estimateTokens` 本地累加的 50% 时
  改信估算值。ctx 用量缓存改为事件驱动失效（`message_end` /
  `tool_execution_end` / `session_compact` / `agent_end` / `turn_end`），
  5s TTL 仅兜 resume 等边角场景，空闲期不再每帧重扫会话。

### 上游合并（v1.0.17 → v1.0.20）

- footer 上下文芯片可选 compaction-point 上限（`footerContextLimit`，
  缓存 + reserve 值校验）。
- Ctrl+O 让位给可展开的 `!` 输出；标准 mermaid 交还 pi 内置渲染器。
- 对话框报告等待输入；面板内切换输入框前缀立即生效；按键提示改用 pi
  注入的按键管理器。
- Agent 回合摘要：完成时刻带日期（`done 11/15 6:51 PM`），write 并入
  edit 计数；本 fork 的 tok/s + TTFT 尾段格式同步迁移到 `formatTimestamp`。
- compact：外层工具（edit/write/ask）出现即给摘要段封口，摘要不再跨 ask
  累加；展开面板按行内容判缓存，滚动不再逐帧重排（本 fork 的
  `compact-card.ts` 同步此修复）。
- 展开工具卡：内联图片补齐底色/树线/对齐、去掉 Input/Output 之间多余
  空行、工具之间留一行空行、图片占位行不再铺底色。
- 测试：清掉恒真与不可达用例，修正断言错位。

## 1.6.1 — 2026-11-11

### 显示

- working 行 token 芯片改为逐帧缓动计数：provider 一次增量通常是 40–110 字符
  （≈10–30 tokens），原来数字整段跳；现在按 ~250ms 时间常数逼近真实值，每帧
  至少 +1，实际约 20ms 走一个 token，跟得上生成速度又不再跳变。回合中途
  provider 的偏小修正值不会让芯片倒退，只有换回合（目标清零）才归位。
  新增 `utils/token-smoothing.ts` 及单测。
- diff 头部去噪：小改动只留 `↳ +2 -1`，不再每张卡都挂
  `diff · unified [━━━━━━━━]`；改动达到 10 行才显示比例条，布局标签弱化后靠右。
- 大 diff 折叠时先露 3 行预览，不用展开就能判断这次改得对不对；`write`
  新建文件也默认露一行内容。预览挑改动量最大的那一段，按删/加比例分配行数，
  并跳过 `-}` / `+}` 这类两边重复的括号和空白 context——追加到文件末尾时
  不会再让无意义的收尾括号占满预览。新增 `diffCollapsedPreviewLines`
  （默认 `"auto"`：纯增/删最多 3 行，删加混合最多 5 行；`0` 恢复只显示摘要），
  `/ccstyle` → Diff → `Collapsed preview` 可调。预览固定一行一条，长代码行
  用 `...` 截断，不会把折叠卡撑高。
- 上下文行整体压暗（保留语法色），长 diff 里 `+/-` 改动行更容易先被看到。
- 展开后 diff 的行底重新调过：不再拿主题 `toolSuccessBg` / `toolErrorBg` 直接混色
  （cc-dark 的行底只有 ~13% 亮度，偏闷；浅色主题又容易过艳），改为取
  `toolDiffAdded` / `toolDiffRemoved` 的色相，把亮度和饱和度归一到统一区间
  （暗色行底 18%、强调 25%，浅色行底 93%、强调 87.5%），和 Codex / Crush /
  Gemini CLI 的 18–22% 档位对齐。四套自带主题、catppuccin 两个主题的深浅观感
  一致，行内强调词底色也不再抢正文。

### 修复

- bash live 尾预览在输出超过 16KB 后不再停住：`textFromResult` 的 16KB 上限取的是
  头部，而 Pi 的 bash 结果本身已是「最后 2000 行 / 50KB」，旧实现会再截成前 16KB，
  后续新输出永远不出现。现在 live 预览、运行中展开视图和落定后的 shell 结果行都
  改取尾部（`tailTextFromResult`）；展开态放宽到 49KB，`show more` 能翻到保留窗口
  的末尾。
- bash 标题里的 `· N lines` 与 `… (N earlier lines)` 改用 Pi
  `details.truncation.totalLines` 的真实总行数；此前只看 16KB 窗口，长命令会少报。

### 兼容与打包

- 开发基线升到 Pi 1.5.0（`@earendil-works/pi-ai` / `pi-coding-agent` /
  `pi-tui`）：完整 `npm run ci` 与热路径基准通过。1.5 的流式渲染优化与本包
  `streamThrottleMs` 并存，基准里 40 帧长回复仍是 `~244ms`（不节流）对
  `~48ms`（默认 10fps），节流继续有效。1.5 起扩展自行注册的工具参数走
  pi-schema 校验；本包只复用官方 `write` definition，不受 TypeBox 收窄影响。
- `@shikijs/cli` 4.5.0 → 4.6.0（`@shikijs/cli` 与 `shiki` 同步升级）。
- `files` 纳入 `CHANGELOG.md`：Pi 1.5 起会读取包根 changelog，在升级后的
  “Extension Updates”里展示更新说明。此前 tarball 不含该文件，提示永远为空。
- 新增 `tests/package-manifest.test.ts`：校验 `pi.extensions` / `pi.themes`
  指向的文件存在、`themes/` 与清单一一对应、extension 内的相对导入不会跑出
  `extensions/`（跑出去的文件不会进 tarball）。
- CI 增加 `npm run bench:check`（`continue-on-error`，仅报告）：热路径基准
  相对 1.8x 容差回退时会留下明显日志，但不阻断发布。

## 1.6.0 — 2026-11-07

### 上游合并（v1.0.16）

- 合并 `upstream/main 5e3ef6b`（v1.0.13 → v1.0.16，38 个提交）：
  - footer 新增会话累计 token 芯片 `footerSessionTokens`（默认关，`Σ 402k`）。
  - 新增 CC Dark HC / CC Light HC 两套高对比主题。
  - 运行中的工具卡可展开查看完整 Input / Output；折叠行保留行尾 `click to show more`
    与已用时间。
  - compact 回合收尾等到消息流式结束、工具真正跑完；同一条消息先正文后 toolCall
    不再拆成两条摘要行；已收尾回合的外露 edit/write/ask 行排到摘要行之下。
  - 工具组子卡首行只剩状态图标时不再多出空行。
  - 展开工具卡贴底点击时保持跟随视口，不再把新内容推出屏幕。
  - 写前快照期间 abort 会阻止落盘并抛错，不留下错误的快照。
  - Agent 回合摘要改为组件自渲染，数字语义色不再被 Markdown 剥掉。
  - 思考完成态可单独设置 `completedPreviewLines`（`follow` = 跟随 `previewLines`）。
- 本地适配：`completedPreviewLines` 同时作用于文档模式折叠正文；fork 的
  pending diff 预告片、bash live 尾预览、耗时与短 `agent_id` 口径保持不变。

### 新增

- 流式正文节流：新增 `streamThrottleMs`（默认 `100`，约 10fps）。Pi 1.x 每个
  `message_update` 都会清空内容容器并重建整段 Markdown，长回复会持续吃 CPU；
  现在只合并流式中间帧，`message_end` 的最终帧始终立即渲染。
  `0` 恢复逐 token 重绘。`/ccstyle` → UI 页 `Stream throttle` 可调。
- 状态栏 run 计时改用 `agent_start` → `agent_settled`：`turn_end` / `agent_end`
  不再停表，自动重试、恢复、排队续跑期间显示的是整段 run 的耗时。
- 回合摘要与 compact 收尾改用 `agent_settled`：重试/续跑期间不再提前出摘要或
  把还要继续的回合标成已结束；摘要统计按 `before_agent_start` 重置，重试产生的
  多个 `agent_end` usage 会累加后只输出一次。
- 新增 `/ccstyle diag`：一次列出扩展/Pi/Node 版本、`updateContent` 补丁链顺序、
  各补丁槽位、本会话 compat 漂移、footer 归属与主配置/状态栏配置路径。
  文本走可滚动的预览面板，方便直接复制反馈。
- 在状态栏开启时于 `/ccstyle` 打开 `Custom footer` 会提示冲突：本次会话上游
  footer 会覆盖 `/statusline`，下次启动又会被状态栏接管。
- compact golden 从 3 条扩到 9 条：进行中 / 已结束 / 展开，覆盖单工具、多工具、
  失败、窄屏与超长输出；拆 `compact-mode.ts` 前先补齐这类整屏安全网。
- 拆分 `compact-mode.ts`（2606 → 1682 行）：摘要/状态文本 → `compact-summary.ts`，
  卡片绘制与展开提示裁剪 → `compact-card.ts`，edit/write rich diff 行 →
  `compact-tool-lines.ts`，live 槽位与状态行 → `compact-live.ts`。主文件只保留
  补丁安装与回合状态机；对外导出路径保持不变。
- 手动 npm 安装可用 `--omit=optional` 跳过 `pi-paster` 的可选 `sharp` 依赖。
- `editDiffCollapsedLines` 支持 `"auto"` 并成为新默认：增删合计 ≤16 行的 edit
  整段展开，超过则收成 `↳ diff +A -D · click to show more` 一行摘要。
  数字配置继续可用（`0` 仍为仅摘要），write 的 `0` 行默认不变。
- thinking 改为文档模式：折叠默认只显示状态行（`✻ Thought for 12s · Section`，
  元信息内联；OpenCode 式，不再显示 `N steps` 或正文预览）；展开直接渲染完整
  reasoning 文档，保留 provider 的 `**Section title**`、段落、列表和代码块，
  不再把摘要列表当成展开内容。`thinkingLiveSummary: false` 可回退旧版 raw preview；
  `thinkingSummaryLimit` 默认从 5 改为 0（0 = 仅状态行；>0 = 预览最新 N 行原文）。
  展开态去掉 `toolSuccessBg` 卡片底色，
  改为淡色左侧竖线（`│`，与工具卡树线同列，正文与工具卡标题同列）；
  状态词/当前小节/正文/竖线分别使用 text / muted / muted / dim，
  与工具卡的标题/正文/树线层级一致，不再整块斜体。
  展开态使用同一条淡竖线；折叠态只有状态行，hover 时状态行末尾追加并提亮
  `expand` / `collapse`。
  活动态不再对状态词做文字扫光，改用 OpenCode 同款 braille 蛇形点
  （`⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏`，90ms 一帧）；下方 working spinner 保留自己的
  星形 glyph + 动词扫光。两者字形不同、各自动画，不再像两个重复的星形 spinner。
  compact 回合只有 thinking/文本、没有工具时，外卡底色改用中性 `toolPendingBg`，
  不再把工具成功绿套在思考上。新增 `thinking-document.ts` 与解析/渲染 golden。
- thinking 标题判定更保守：`**Bold**` 只有在文档开头、空行/围栏之后，且后面是
  空行或文档结束时才切成 section；段落中间的强调行、`**Lead**\n正文` 不再误判。
  ATX 标题保持原规则。
- 文档模式展开可选用尾部窗口：`thinkingDocumentMaxLines`（默认 `0` = 全文，
  `/ccstyle` → Thinking 页可调）。超过上限时顶部显示
  `… N earlier lines hidden`，与旧版 raw preview 的提示一致。
- 展开文档遇到引用式链接定义（`[label]: url`）时回退整篇渲染，避免逐 section
  渲染导致跨小节引用失效；围栏内的定义不触发。
- 纯文本折行改为按字素簇切分（`Intl.Segmenter`），emoji ZWJ、组合音标不会被
  拆到两行；CJK 避头尾规则不变。
- 流式节流升级为两档：正常按 `streamThrottleMs` 合并；积压超过 8 帧时进入
  250ms 的 catch-up 立即 drain，再回到正常间隔（Codex Smooth/CatchUp 的简化版）。
  最终帧仍无条件直通。

### 修复

- fullscreen 选区复制会把 thinking 文档的左竖线 `│`、旧版状态行里的 `N steps` /
  `expand` / `collapse` 以及 `… N earlier lines hidden` 提示一起复制走。现在按树线规则
  剥掉竖线，并过滤 thinking 专属的内联状态与尾部窗口提示，只保留正文。

### 性能

- 新增流式渲染基准（60fps 合成时钟，40 次 update / 约 5.6 万字符）：
  latin 297ms → 54ms（5.5×），cjk 140ms → 26ms（5.4×）。`bench:hot` 与
  `bench-baseline.json` 已包含该指标。
- `bench:hot` 把流式指标拆成 `updateContent` / `render` 两段：内容不变的重复
  render 仅约 0.44ms/帧，剩余成本集中在内容变化后的 Markdown 解析。CPU profile
  显示热点为 marked 的 `RegExp`/`inlineTokens` 与 LaTeX 块探测正则，属于 Pi 内部
  解析路径，暂不做本地缓存/增量改造，避免负收益。
- thinking 文档新增增量构建器：追加时只重解析最后一个 section，前面的索引直接复用。
  `bench:thinking` 实测 2000 sections / 310 KiB / 约 5000 次更新：逐帧全量解析
  约 5166ms → 257ms（约 20×）；展开态 Markdown 也按 section 缓存，流式时只重渲染
  正在增长的最后一段。
- 展开文档新增 section 级渲染缓存（按 section 对象身份 + 宽度 + 主题），
  流式展开只重建正在增长的最后一段；渲染结果连 padding 一起缓存，避免每帧
  对整篇文档重跑 `visibleWidth`。`bench:thinking` 的 120 帧流式渲染：
  2000 sections / 310 KiB 展开约 50ms、折叠约 15ms（改动前同一基准展开约 7.1s）。
  重结构文档（列表 + 围栏代码，501 KiB / 22k 行）首次展开约 60ms，
  去掉展开态逐行右填充后约为改动前（166ms）的三分之一。
  `thinkingDocumentSectionCount` 改用解析期算好的 `hasBody`，不再每次渲染
  slice + trim 全文。折叠摘要默认只取 1 行，无围栏时从尾部反向扫描，
  不再把整段长 reasoning split 成所有行；479 KiB / 8000 行实测约 0.016ms/次。
  增量构建器也不再原地修改已返回的 sections 数组，旧文档快照保持稳定。
- 展开文档新增稳定前缀行缓存：按 `messageTimestamp:runStartIndex` 保存已渲染行与
  section 起始位置，下一帧只截断并重建最后增长的 section，不再每帧把 22k+ 行
  重新 push 成新数组；宽度/主题/内边距变化才整篇重建，缓存上限 4 份、约 8 MiB。
- 旧的整篇展开 Markdown 缓存（legacy raw preview）增加 4 MiB 字符预算，避免多份
  大文档长期驻留；文档模式不再经过这层缓存。

## 1.5.0 — 2026-11-01

### 新增

- 新增 `extensions/compat/pi-internals.ts`：把 `ToolExecutionComponent` /
  `AssistantMessageComponent` / `Markdown` / `Container` 原型、`contentBox`、
  `previousViewportTop`、`previousLines`、终端尺寸收进单点适配。Pi 升级后内部
  接口缺失时，对应补丁自动放弃并回退原生渲染，不再半装；`session_start` 后
  以 warning toast 提示一次缺失项。
- CI 新增 `peer-latest` job：每次推送都用 npm 上最新的 `@earendil-works/pi-*`
  跑 typecheck + 全量测试，提前发现上游漂移。
- 新增性能门禁 `npm run bench:check`：基准结果按同机 `calib: measureWidth`
  归一化后与 `scripts/bench-baseline.json` 比较（默认 1.8x、0.3ms 噪声豁免），
  CI `perf` job 强制执行；`npm run bench:update` 重写基线。
- 新增落盘布局快照 `tests/golden/`（20 个场景）：diff 宽度梯度 40/80/120、
  unified/split、折叠/展开，工具卡成功/失败/展开，工具组折叠/展开，状态栏
  全量/窄屏/运行中。输入固定时钟、主题与虚拟 cwd；`npm run test:golden`
  比对，`test:golden:update` 更新。拆文件或调间距时能直接看到整屏 diff。
- 工具组头部在全部结算后报**总耗时**（各工具 `durationMs` 之和，`≥1s` 才显示）：
  `● Multiple Tools: 3 done · 2.4s · Read×2, Bash×1 · click to show more`。
- 组内折叠行报产出体积：`Read a.ts · 12 lines`、`Grep "TODO" · 3 matches`、
  `Find "*.ts" · 2 files`、`Ls . · 4 entries`；空结果用 `no matches` / `no files` /
  `empty` 短语。只对内置 read/grep/find/ls 生效，MCP 与扩展工具不猜口径。
  结果末尾的 `[N entries limit reached...]` / `[50.0KB limit reached]` 通知块不计入；
  grep 的 context 模式只数 `path:N:` 匹配行。
- `/context` 在用量副标题下增加缓存命中行：`cache 84% hit · 120k read · 8k write`
  （命中率 = cacheRead / (input + cacheRead + cacheWrite)；无缓存活动时不显示）。
- 状态栏配置支持热加载：监听 `statusline.json` 所在目录，保存后 footer 自动刷新；
  `/statusline worktree on|off` 可立即切换 L2 的 worktree 段，不用改文件或 `/reload`。
- fullscreen 选区复制默认 clean copy：剥掉工具卡树线（`├ └ │ ↳`）、代码框
  （`╭─╮ │ │ ╰─╯`）和 `… N more lines` / `click to render all` 提示，只留正文；
  列 0 的 Markdown 引用块、diff 的 `+/-` 标记和正文缩进保持原样。
  `/ccstyle` → UI 页 `Clean copy` 可关。

### 性能

- 状态栏热路径不再每秒重建上下文统计：`getContextUsage()` 按会话叶子 + 模型缓存
  （5s TTL 兜底），状态栏配置只在会话启动读一次，渲染路径不碰文件。
- 会话用量改为增量累计：新叶子是缓存叶子后代时只累加新增 entry，
  分支切换/回退才全量重扫（20k 条实测约 0.95ms → 0.011ms/次）。
- bash 实时尾预览改为从末尾反向找最后 N 行，不再 split 整个输出；
  CR 只在需要时归一、尾空行手动回退（6.2MB / 20 万行：15.7ms → 2.6ms/次；
  同一输入重复渲染 <0.001ms）。
- 工具结果折叠摘要不再 split 全文：行数改换行计数，正文行按 result 对象
  WeakMap 缓存（源文本变化自动失效）。
- 新增 `npm run bench:hot`：状态栏用量、bash 尾预览、展开态 diff 上限的固定基准。
- 新增 `utils/width.ts` 快速测宽：ASCII + 本扩展自绘字形走单遍扫描，其余回落
  `visibleWidth`；diff 展开 2200 行 364ms → **94ms**，`render all` 753ms → **172ms**
  （`renderUnified` 154ms → 16ms）。`truncateByWidth` 同步改为按字素簇截断。
- bash 尾预览支持流式追加增量：新输出以旧输出为前缀时只扫新增后缀，
  6.2MB 追加一行 9.8ms → **3.2ms**。
- write/edit 流式预览的指纹改为增量 FNV-1a：只哈希新增后缀，不再每帧重扫全文。
- SGR 处理加热路径：单参数 SGR 跳过 split/map/filter，无 ANSI 行直接返回。
- Shiki 预热延后到首屏之后 2s（会话切换会取消），启动少约 90ms、
  峰值 RSS 少约 24MB；诊断日志改为 `PI_CC_SPINNER_DEBUG=1` 才开启。
- PR 号缓存加上限（64，LRU）；鼠标层不再每帧复制整屏行数组；
  transcript 右内缩容器定位加缓存（每 64 次全扫自愈）。

### 新增

- 状态栏在回合运行中显示 `run 12s`（每秒刷新，不足 1 秒不显示；
  `turn_end` / `agent_end` 后自动消失），长时间任务不用回头看 working 行。
  用量累计按会话 leaf id 缓存，每秒重绘不再扫描整个分支。

### 修复

- `statusline.json` 改为原子写（临时文件 + rename），写到一半崩溃不会留下
  半截 JSON 导致设置全丢。
- 展开态 diff 加 2000 行安全上限：先渲染前缀，末尾给
  `… N more diff lines · click to render all`；再点一次才全量解析/着色，
  避免几千行 edit/write 展开时卡住整屏。
- 组头工具列表按次数降序、同次数按名称排序：`Bash×3, Read×1` 先看跑得最多的工具。
- 组内折叠行在窄屏下先让 `offset=` / `limit=` 这类 detail 让位，保住路径或命令本身；
  主参数本来就很短（如 `a.ts`）时不按 30 列硬卡，detail 照常显示。
- read/grep/find/ls 的慢调用（≥1s）在产出后补耗时，组内行与单卡同口径：
  `Read big.ts · 120 lines · 1.5s`；快调用不挂数字。
- diff 里的超长单行（压缩后的 JS/CSS）最多展开 24 个视觉行，末行以 `…` 收尾，
  不再把滚动区撑到几千行；普通长行仍完整换行。
- diff 词级高亮增加相似度闸门：非空白词元重合度低于 25% 的改写只保留整行红/绿，
  不再逐个词打点，减少「整行都是高亮」的噪点。
- 状态栏成本显示：`$1` 以上两位小数，以下按有效小数（`$0.05` / `$0.012`），
  不足 `$0.005` 整段隐藏——不再把 `$0.004` 显示成误导性的 `$0.00`。
- `formatTokens` 遇到 `NaN` / `Infinity` 回 `?`，负数归 0，避免异常值漏进状态栏。

### 仓库

- 新增 `CONTRIBUTING.md`、`SECURITY.md`、issue 模板（bug / feature）、
  PR 模板与 Dependabot 周更配置。

## 1.4.3 — 2026-10-30

- README：新增中英 FAQ（互斥安装、fullscreen、状态栏、Windows/WSL、回退原生），
  修正兼容性描述为 Pi `>=1.2.0`。
- 新增本 `CHANGELOG.md`。
- CI：拆成 Lint / Typecheck / Test 三步，固定 `init.defaultBranch`；
  coverage 报告改为非阻塞。
- 测试：`COLORTERM` 固定为 truecolor，修复 CI（无终端环境）上的语法色断言。
- 无运行时行为变更。

## 1.4.2 — 2026-10-29

- README：新增工具卡分组、compact 汇总、`/context` 三张真实终端截图（中英同步）。
- 无代码变更。

## 1.4.1 — 2026-10-29

- npm 元数据：描述改为功能导向，keywords 补 `tui` / `terminal-ui` / `diff` /
  `theme` / `statusline`。
- README：标题改回包名 `pi-claude-code`，开头补定位与四条卖点，增加下载量徽章。
- 无代码变更。

## 1.4.0 — 2026-10-29

### 新增

- 子代理完成通知卡：`Subagent Finished <id> · N tool uses · tokens · cost · 耗时`，
  与相邻工具自动并组，可展开查看 description / 结果 / 错误。
- `Agent` 工具改由 ccstyle 渲染，是否走原生由 `excludeRenderers` 决定。
- diff 高亮改为按 omission 分段缓存，`/context` 用量数字列贴右并降为次级色。

### 上游同步

- merge `minuque/pi-cc-extensions` v1.0.9 → v1.0.12（37 个提交）。
- 按文件级移植 `timvdhoorn/cc-my-pi` v1.4.1 → v1.4.3 的相关修复：
  - git-info 轮询在 `ExtensionContext` 失效后自停（嵌入式会话 `dispose()` 不发
    `session_shutdown`，避免后台每 3s 起 git 进程）；
  - 延迟安装器吞掉 stale-ctx 异常，并在 switch / fork / tree / shutdown 前取消。

### 修复

- diff 省略行 `⋮ N lines` 的行数被高亮器清空。
- `write` 交回官方路径解析，WSL 的 `/mnt/<drive>/` 不再落到影子树。
- 会话重建 / 回放 / 切换样式后，最后一个回合不再停在 `Running`。
- `excludeRenderers` 匹配忽略大小写，面板候选去重。

### 说明

- 本 fork 保留：frame 弹框、P3 三段式标题、OSC8 路径、spinner/shimmer、
  两行状态栏、`elapsedMs` 计时、8 位短 `agent_id` 回落。
- 测试：787 例，786 通过 / 1 跳过。
---

## 上游发布记录 / Upstream releases

## [1.0.19]

### 新增功能 / New Features

- 回合摘要末尾追加完成时刻，显示为 `done 6:51 PM`；重新打开会话仍是当时的时间。（#82，by @tarnish233）
  Round summaries now end with the completion time as `done 6:51 PM`, and keep the original time when the session is reopened. (#82, by @tarnish233)
- 回合摘要把 write 并入 edit 计数，同一文件先写再改只算一次。
  Round summaries count writes together with edits, so writing and then editing one file counts once.

### 体验优化 / Improvements

- 展开卡里工具之间留一行空行，各段贴得更清楚。
  Tool blocks in expanded cards get a blank row between them, so each section stands out.

### 修复 / Fixed

- `/new`、`/reload` 重置输入框后不再写回旧编辑器，前缀等设置按重置后的状态生效。
  After `/new` or `/reload` resets the editor, the old editor is no longer written back, so the prompt prefix and other settings follow the reset state.

## [1.0.18]

### 变更 / Changed

- 展开卡里 Input 与 Output 之间的空 rail 行去掉，两段内容贴得更近。
  The empty rail row between Input and Output in expanded cards is gone, so the two sections sit closer.

### 修复 / Fixed

- 分组展开卡里的内联图片补齐底色、树线和缩进，图片与 Output 正文对齐；图片上方的空行不再残留。（#101，by @zfh18）
  Inline images in expanded group cards now get the background, tree line and indent, aligned with the Output body, and the blank rows above them no longer linger. (#101, by @zfh18)

## [1.0.17]

适配 pi 1.5.x。
Pi 1.5.x compatibility.

### 变更 / Changed

- `Ctrl+O` 让位：对话区有可展开的 `!` / `!!` 命令输出时，展开键交回 pi 收起或展开命令行输出；其余情况仍打开会话浏览层。
  `Ctrl+O` yields: when the conversation has an expandable `!` / `!!` command output, the expand key goes back to pi to collapse or expand that output; otherwise it still opens the transcript browser.
- 标准 ```mermaid 交给 pi 内置渲染器（1.5.1 起支持饼图、自定义样式、可点击标签，并会画在展开的 summary 里）。插件只接管 `statediagram`、`classdiagram`、`erdiagram`、`sequencediagram` 这类方言 fence。
  Plain ```mermaid blocks go back to pi's built-in renderer, which draws pie charts, custom styles and clickable labels since 1.5.1, and also draws inside expanded summaries. The plugin only takes dialect fences such as `statediagram`, `classdiagram`, `erdiagram` and `sequencediagram`.
- Markdown 转换新增 `custom` 与 `summary` 两个作用面：自定义消息和展开的 summary 里，圈数字与方言图不再变回原样。
  Markdown conversion also runs on `custom` and `summary`: circled numbers and dialect diagrams no longer revert to raw text there.
- 按键提示改用 pi 注入的按键管理器与 `keyText()`：`keybindings.json` 里的自定义绑定在启动头、工具卡提示和浏览层里都能正确显示。
  Key hints now read pi's injected keybinding manager and `keyText()`, so bindings from `keybindings.json` show up correctly in the startup header, tool-card hints and the transcript browser.
- `/ccstyle` 面板与 `/context` 弹层报告「等待用户输入」（OSC 7501）；面板内切换 ❯ 前缀立即生效，不再等面板关闭。
  The `/ccstyle` panel and the `/context` overlay report "waiting for user input" (OSC 7501), and switching the ❯ prefix inside the panel takes effect at once instead of after it closes.
- 开发依赖对齐 pi 1.5.2，`typecheck` 与测试不再对着 1.1.0 的类型运行。
  Dev dependencies align with pi 1.5.2, so `typecheck` and the tests no longer run against 1.1.0 types.
- 新增 `footerContextLimit`：上下文芯片分母可选完整窗口（`window`，默认）、Pi 的自动压缩触发点（`compaction`）或两者兼显（`both`）。
  New `footerContextLimit`: the context chip denominator can be the full window (`window`, default), Pi's auto-compaction point (`compaction`), or both (`both`).

### 修复 / Fixed

- 方言 fence 的正文自带类型头时不再重复补 fence 名：重复头会让 grok-mermaid 解析失败退成源码框，或把类型头画成一个节点。
  A dialect fence body that already carries its type header no longer gets a second one: the duplicate made grok-mermaid fail and fall back to a source box, or drew the header as a node.
- README 的兼容性与全屏启动方式更正为 Pi `^1.5.1` 和 `--tui-mode fullscreen`。
  README compatibility and fullscreen launch corrected to Pi `^1.5.1` and `--tui-mode fullscreen`.
