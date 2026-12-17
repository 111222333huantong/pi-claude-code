# pi-claude-code 深度优化方案

> 调研基线：`main` · `7128778` · `pi-claude-code@2.0.0-rc.1` · Pi `1.10.0` · Node.js `22.23.2`  
> 文档状态：待评审。本文记录调研结果和建议，不代表修复已实施，也不是已确定的发版承诺。

**建议在 2.0 正式版前暂停大型功能扩张，先修复公开渲染路径、跨回合回滚和大文件 Write Diff。** 前两项已经复现功能异常，第三项在极端覆盖写场景中能让一次同步渲染超过 600ms。三者都没有被当前的常规 CI 拦住。

项目已经具备工具卡、Rich Diff、Compact、Thinking、状态栏、鼠标交互、会话引用和代码回滚。下一阶段应优先保证这些能力在真实使用中可靠、流畅，并降低跟随 Pi 升级的维护成本。

## 目录

1. [优化路线](#roadmap)
2. [成熟项目调研](#references)
3. [当前基线与问题清单](#baseline)
4. [P0：渲染与回滚正确性](#correctness)
5. [性能专项](#performance)
6. [架构与上游兼容](#architecture)
7. [配置与用户体验](#experience)
8. [测试与工程体系](#engineering)
9. [代码精简与模块边界](#maintenance)
10. [建议版本规划](#releases)
11. [验收指标](#acceptance)
12. [暂不做的事情](#non-goals)
13. [执行顺序](#execution)

<a id="roadmap"></a>

## 一、优化路线

| 路线 | 目标 | 主要影响范围 | 风险 | 建议 |
|---|---|---|---|---|
| A. 稳定性优先 | 修复回滚、交互、生产路径测试 | 工具卡、鼠标、快照、测试夹具 | 低至中；恢复操作需单独审查 | 最优先 |
| B. 性能优先 | 降低输入、流式输出、长会话和大文件延迟 | Diff、流式调度、会话浏览、状态栏 | 中 | 第二阶段，极端 Diff 阻塞列为发布前必修 |
| C. 架构优先 | 减少原型补丁，统一状态生命周期 | 整个渲染体系 | 高 | 按职责逐步实施 |

**推荐 A → B → C。** 每项改动先补复现或性能基准，再修改实现。功能修复与大型重构分开，确保每个步骤都能独立验证和回退。前两个阶段优先使用已有依赖与 Pi 公开 API。

<a id="references"></a>

## 二、成熟项目调研

### 2.1 对标项目与取舍

| 项目 | 研究对象 | 可借鉴做法 | 不直接照搬的部分 |
|---|---|---|---|
| [Claude Code](https://code.claude.com/docs/en/checkpointing) | Checkpoint 与对话管理 | 以用户请求作为恢复点，明确代码和对话的恢复范围 | 不直接改变本项目 `/undo` 的单次 Write 语义 |
| [OpenCode](https://github.com/anomalyco/opencode) | Session Revert、Snapshot | 跨回合收集补丁、文件去重、恢复前备份、定时维护 | 不要求工作区本身必须是 Git 仓库 |
| [OpenAI Codex](https://github.com/openai/codex) | 流式内容收集与调度 | 根据积压量和等待时间切换调度，区分完整内容和活动尾部 | 不替换 Pi Markdown 渲染器 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | 虚拟列表与滚动 | 项目标识、高度索引、滚动锚点、批量更新 | 不引入 React 或 Ink |
| [Pi](https://github.com/earendil-works/pi) | TUI 与公开扩展 API | 复用宿主的渲染、缓存、滚动和让位机制 | 不在插件层重写整套主屏渲染 |
| [VS Code](https://code.visualstudio.com/updates/v1_103#_chat-checkpoints) | Chat Checkpoints | 恢复前展示受影响文件和历史范围 | 不要求完整 IDE 工作区模型 |
| [jsdiff](https://github.com/kpdecker/jsdiff) | 大文件差异算法 | 通过 `timeout` 和 `maxEditLength` 限制计算成本 | 不把达到预算后的估计值显示为精确统计 |
| [xterm.js](https://github.com/xtermjs/xterm.js) | 终端状态模拟 | 验证最终屏幕状态，而不仅是组件返回的字符串 | 先用已有夹具和 tmux 验证需求，再评估新增测试依赖 |
| [pi-cc-extensions](https://github.com/minuque/pi-cc-extensions) | 同源实现 | 持续跟踪上游缺陷和兼容修复 | 不整包覆盖 fork 的本地行为 |

### 2.2 Claude Code 与 VS Code：恢复点要符合用户的时间认知

用户选择“回到某次请求之前”，通常希望看到当时的文件状态，而不是仅撤销那次请求恰好碰过的文件。恢复菜单应说明三个边界：

- 追踪的是哪些编辑工具产生的变化。
- Shell、外部编辑器和其他进程的变化是否可能受到影响。
- 恢复代码、恢复对话和重新总结分别改变什么。

Claude Code 的文件检查点按用户请求组织，代码恢复与对话恢复可以分开选择；VS Code 的 Chat Checkpoints 也强调同时恢复工作区变化与会话历史。值得借鉴的是恢复语义和可审阅性，不只是菜单外观。

来源：[Claude Code Checkpointing](https://code.claude.com/docs/en/checkpointing) · [Agent SDK File Checkpointing](https://code.claude.com/docs/en/agent-sdk/file-checkpointing) · [VS Code Chat Checkpoints](https://code.visualstudio.com/updates/v1_103#_chat-checkpoints)

### 2.3 OpenCode：按历史区间恢复，单独维护快照

调研的 `v1.2.0` 实现从目标消息开始收集后续补丁，恢复时按文件去重，并在恢复前记录当前状态，为反向恢复保留依据。快照垃圾回收由定时调度器执行，而不是放在每次编辑操作的等待链路上。

本项目可以保留 Shadow Git 的 Blob 与引用设计，只改变恢复计划和维护时机。Pi 的会话是树，必须沿当前分支确定区间，不能简单按时间或 ID 排序整个会话库。

来源：[OpenCode session/revert.ts](https://github.com/anomalyco/opencode/blob/v1.2.0/packages/opencode/src/session/revert.ts) · [OpenCode snapshot/index.ts](https://github.com/anomalyco/opencode/blob/v1.2.0/packages/opencode/src/snapshot/index.ts)

### 2.4 Codex：按显示积压调度，不逐条补画过时内容

Codex 将原始 Markdown 收集、内容提交与调度策略分开。收集器以换行划定已完成源码的边界；调度器综合队列深度和最旧内容的等待时间，在 `Smooth` 与 `CatchUp` 间切换。进入与退出使用不同阈值，避免频繁切换。

```text
Smooth：正常节奏提交
    │ 积压深度或等待时间过高
    ▼
CatchUp：批量消化积压
    │ 压力下降并持续稳定
    ▼
Smooth：恢复正常节奏
```

本项目接收的主要是不断增长的完整消息快照，不需要逐条补画中间状态。可以只保留最新快照，并限制单位时间内的实际绘制次数。换行提交边界也不等于完整 Markdown 可以按任意换行安全拆分，表格、代码围栏和引用定义仍需要专门处理。

来源：[MarkdownStreamCollector](https://github.com/openai/codex/blob/main/codex-rs/tui/src/markdown_stream.rs) · [AdaptiveChunkingPolicy](https://github.com/openai/codex/blob/main/codex-rs/tui/src/streaming/chunking.rs) · [Commit Tick](https://github.com/openai/codex/blob/main/codex-rs/tui/src/streaming/commit_tick.rs)

### 2.5 Gemini CLI：把滚动成本限制在视口附近

Gemini CLI 的虚拟列表维护稳定项目标识、测量高度、估计高度、累计位置和滚动锚点。同一绘制周期内产生的多个滚动操作可以基于待提交位置继续累积。

对本项目来说，最适合先应用这一思路的是自有的 `Ctrl+O` 会话浏览层。初期使用已测量的精确高度索引即可，不必一次引入完整的估高与虚拟化体系。

来源：[VirtualizedList.tsx](https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/ui/components/shared/VirtualizedList.tsx) · [useBatchedScroll.ts](https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/ui/hooks/useBatchedScroll.ts)

### 2.6 Pi：沿宿主提供的能力演进

[Pi PR #11968](https://github.com/earendil-works/pi/pull/11968) 将 fullscreen 纯滚动帧与内容更新帧分开。以下是**上游报告的数据，不是本项目的本地基准**：

| 会话长度 | 完整渲染 | 仅视口更新 |
|---|---:|---:|
| 26,000 行 | 4.2ms | 1.0ms |
| 104,000 行 | 15.3ms | 1.1ms |

[Pi PR #12991](https://github.com/earendil-works/pi/pull/12991) 进一步复用 regular 主屏上方未变化的行。Pi 1.10 的本地适配已转向 `prepareFrame`。

后续重点是避免插件无意中让宿主缓存失效，优先使用 [Pi 公开扩展 API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)，只在宿主尚未覆盖的交互上保留受控补丁。

<a id="baseline"></a>

## 三、当前基线与问题清单

### 3.1 验证范围

测试使用独立临时配置和测试目录。额外实验只在临时目录或进程内运行，未改写仓库源码、基准文件或 Golden 快照。实验结果反映本机、当前版本及指定输入，不保证在所有平台得到相同耗时。以下微基准与交互复现尚未全部进入仓库的自动化测试。

| 检查 | 调研结果 |
|---|---|
| `npm run ci` | Biome、TypeScript 通过；1021 项测试，1020 通过，0 失败，1 跳过 |
| `npm run test:golden` | 37/37 通过，包含 1 项父测试和 36 份快照 |
| `npm run coverage` | 行 91.09%，分支 83.11%，函数 83.57% |
| `npm run bench:check` | 通过，默认容差 1.8 倍、噪声下限 0.3ms |
| 未覆盖 | Windows 盘符语义用例在当前宿主跳过；本轮未做真实终端鼠标和跨平台人工验收 |

现有测试基础较好，但 `node:test` 下的默认工具渲染路径与生产环境不同。测试通过不能替代公开路径的交互验证。

### 3.2 问题清单

| 编号 | 问题 | 证据 | 优先级 |
|---|---|---|---|
| A1 | 公开 Renderer 下长输出“显示更多”变成收起卡片 | 已修：`resolveToolIoView` 优先 `resultRendererComponent`（见 A1 实施结果） | P0 |
| A2 | `/rewind` 跨回合恢复不完整 | 已修：区间快照 + 计划/确认/备份（见 A2 实施结果） | P0 |
| A3 | 快照全部跳过仍继续回滚对话 | 已修：仅 `complete` 才导航，其余明确提示（见 A3 实施结果） | P0 |
| A4 | 多个快照实例可能覆盖历史记录 | 已修：项目级文件锁 + 每次读盘（见 A4 实施结果） | P0 |
| A5 | 生产渲染路径与 Golden 基准存在差异 | 已修：两条路径 36/36 逐字一致（见 A5 实施结果） | P0 |
| B1 | 大规模覆盖写 Diff 同步阻塞 | 已修：1,500 行全量覆盖折叠 421.1ms → 15.1ms（见 B1 实施结果） | P0 |
| B2 | 超过 50 个快照回合后捕获耗时显著增加 | 已修：65 回合第 51–65 段 P95 104.25ms → 17.81ms（见 B2 实施结果） | P1 |
| B3 | 高频流式输出时节流退化 | 已修：5ms × 200 帧下游更新 168 → 11（见 B3 实施结果） | P1 |
| B4 | `Ctrl+O` 浏览层每帧遍历全部内容 | 已修：50k 行纯滚动 P95 3.289ms → 0.007ms（见 B4 实施结果） | P1 |
| B5 | 状态栏启动时重复采集 Git | 已修：full 6→3、branch 2→1、off 3（见 B5 实施结果） | P1 |
| C1 | Pi 1.10 主屏补丁诊断不准确 | 已修：diag 按实际挂点报告 prepareFrame（见 6.3 实施结果） | P1 |
| C2 | 配置损坏时启动警告没有正确保留 | 已修：TDZ 导致警告丢失，已补回归（见 7.1 实施结果） | P1 |
| C3 | README、配置文档与代码有漂移 | 已修：`signs`→`classic`、Essentials 10→9、样例重新生成（见 7.1 实施结果） | P2 |
| C4 | Compact 多处全局组件扫描 | 已测量：事件驱动、非每帧；9,002 节点全树 0.605/0.927ms，决定不加常驻索引（见 6.2 实施结果） | P2 |

P0：正式版发布前处理。P1：有可测收益或明确的可靠性问题，尽快安排。P2：先补证据或随维护工作推进。

<a id="correctness"></a>

## 四、P0：渲染与回滚正确性

### A1. 修复公开 Renderer 下的工具卡交互

**建议作为第一项改动。**

涉及：[ccstyle-tool.ts](../extensions/renderer/tool/ccstyle-tool.ts) · [tool-io.ts](../extensions/renderer/tool/tool-io.ts) · [mouse/interaction.ts](../extensions/renderer/mouse/interaction.ts) · [default-mode.ts](../extensions/renderer/default-mode.ts)

公开路径使用 `registerToolRenderer`，展开后由 `withExpandedCardBackground()` 增加 `Box`，补回背景与内边距。鼠标逻辑却仍直接对 `resultRendererComponent` 调用 `isExpandedToolIoView()`。

```text
旧路径：ToolExecutionComponent → ExpandedToolIoView
公开路径：ToolExecutionComponent → Box → ExpandedToolIoView
```

实验使用真实 Pi `ToolExecutionComponent` 和项目的 [Lazy Proxy 夹具](../tests/fixtures/lazy-tui.ts)，模拟 80 列全屏布局。Bash 输出 25 行，展开上限 10 行，单击 `… 15 more lines · 1.2s · click to show more`。

| 行为 | 旧路径 | 公开路径 |
|---|---|---|
| 结果组件 | `ExpandedToolIoView` | `Box` |
| 鼠标层识别 IO View | 是 | 否 |
| `context.state` 持有 IO View | 是 | 是 |
| 预览调用次数 | 1 | 0 |
| 点击后卡片保持展开 | 是 | 否 |

**改动建议：**

1. 先在真实工具组件上补公开路径的失败用例，不直接把裸 `ExpandedToolIoView` 填进测试桩。
2. 保留公开 Renderer 和外层 `Box`。显式关联包装组件与实际 IO View，优先复用已有 `context.state.ccstyleIoView`。
3. 让点击、Hover 和组件复用使用一致的 IO View 解析规则；组件重建后不得命中旧视图。
4. 不在每次鼠标移动时递归搜索整个组件树。

**验收：** Input 和 Output 提示均能打开对应完整内容，点击后卡片保持展开；Hover、拖选复制和正文单击收起不退化。覆盖单卡、工具组、Compact 内卡、两条 Renderer 路径，并在真实终端复验。

### A2. 按当前分支的历史区间恢复代码

涉及：[rewind/index.ts](../extensions/feature/rewind/index.ts) · [points.ts](../extensions/feature/rewind/points.ts) · [snapshot-git.ts](../extensions/feature/rewind/snapshot-git.ts) · [回滚测试](../tests/rewind-code.test.ts)

当前 `runRewind()` 只调用 `store.restoreTurn(point.entryId)`。该方法只遍历所选回合自己的文件，不覆盖此后其他回合首次修改的路径。

| 操作 | `a` | `b` |
|---|---|---|
| 初始状态 | `a0` | `b0` |
| 第一轮修改 `a` | `a1` | `b0` |
| 第二轮修改 `b` | `a1` | `b2` |
| 选择回到第一轮前：实测 | `a0` | **`b2`** |
| 选择回到第一轮前：预期 | `a0` | `b0` |

对话已导航到第一轮之前，界面提示恢复了一个文件，但 `b` 仍处于第二轮后的状态。

**推荐流程：**

```text
选择用户回合
  → 固定当前分支和叶节点，确定从目标回合到当前叶子的历史区间
  → 收集区间内所有追踪过的 edit/write 文件
  → 按规范化路径去重，取每个文件在区间内首次触碰前的基线
  → 生成恢复计划，标出新增、修改、冲突、缺失和跳过项
  → 展示影响范围并确认
  → 再次检查会话空闲、分支和文件状态
  → 保存恢复前备份，执行恢复并检查结果
  → 按用户选择决定是否导航对话
```

关键约束：

- 只沿当前分支计算，排除兄弟分支和其他会话独有的文件。菜单展示的最近 20 个回合不等于恢复区间的存储上限。
- 同一路径多次变化只执行一次恢复。首次基线丢失时不能用后续基线冒充目标时间点。
- 即使目标回合没有直接修改文件，只要后续区间有可恢复变化，也应能选择恢复代码。
- 新建文件只有在确认由追踪操作创建、且没有后续未确认修改时才可移除。失败或取消的工具调用不能仅凭写前快照认定为已改变文件。
- 保存工具成功后的内容指纹，用于识别之后的手动修改、Shell 修改或其他进程写入。历史快照没有该信息时按“状态未知”处理。
- Bash 未追踪的改动不在恢复承诺内；如果它改过同一个追踪文件，恢复旧内容仍可能覆盖该改动，必须先提示。
- 保留 `/undo` 的独立语义：撤销本次运行最近一次有可用写前元数据的 Write，而不是按会话区间恢复。

**建议交互示例：**

```text
╭─ Rewind ──────────────────────────────────────╮
│ Restore to before: Refactor renderer          │
│ 3 turns · 4 files                             │
│                                              │
│ M  extensions/renderer/index.ts               │
│ M  extensions/renderer/compact-mode.ts        │
│ M  tests/compact-mode.test.ts                 │
│ D  extensions/renderer/new-helper.ts          │
│                                              │
│ 1 file changed outside tracked edits         │
│                                              │
│ › Review changes                             │
│   Restore code and conversation              │
│   Restore conversation only                  │
│   Cancel                                     │
╰──────────────────────────────────────────────╯
```

**验收：** 覆盖不同文件跨回合、同文件反复修改、先新建后编辑、仅对话回合、分支切换、历史快照过期和当前内容冲突。不得修改项目 Git 的 HEAD、暂存区或无关文件。

### A3. 恢复不完整时，不静默推进对话

当前判断主要依赖 `nothingHappened && (errors.length > 0 || !turnFound)`。当存在快照条目但全部是 `skipped` 时，仍可能继续导航。

隔离实验将容量上限设为 4 字节并捕获一个 5 字节文件。`hasTurn()` 返回 `true`，选择 `Code + conversation` 后文件未恢复，仍导航到目标，提示 `Code: skipped 1.`。

| 建议状态 | 行为 |
|---|---|
| `Complete` | 已完整恢复或验证目标状态本已满足，允许继续 |
| `Partial` | 有缺失、跳过或部分失败，展示明细，不自动推进 |
| `Failed` | 明确失败，不导航对话 |
| `Conflict` | 文件状态有额外变化，先让用户审阅 |
| `Unavailable` | 没有可用代码基线，不提供不可执行的代码恢复操作 |

先检查计划完整性，再开始修改文件。恢复前保留可用的反向备份。恢复过程中出现部分失败、`navigateTree` 被取消或抛错时，应明确说明哪些操作已完成，并提供补偿路径。不能把文件系统变化和会话导航描述成天然的原子事务。

**验收：** 全部跳过、部分失败、导航被取消、导航时会话变忙、仅代码和仅对话五类场景均有测试；代码恢复不完整时不会未经确认改变对话位置。

### A4. 解决多会话快照索引覆盖

目前同一工作目录共享 `snapshots.json`，每个 `SnapshotStore` 会缓存自己读取的完整索引。实例内 Promise 队列只能串行化本实例的工作，不能协调其他实例或进程。

```text
实例 A、B 分别预读空索引
A 捕获 u1；B 捕获 u2
新实例读取：u1 = false，u2 = true
```

**建议分两步做：**

1. 先保留现有格式，在项目级互斥范围内重新读取、合并并原子替换索引，协调引用更新和维护任务。增加两个独立进程的并发测试，不能只测单实例队列。
2. 再评估按会话拆分索引，保留共享 Blob 存储。处理旧索引兼容、`/fork` 的继承关系、跨会话引用和保留策略，再决定是否迁移。

候选布局，不是本轮必须执行的迁移：

```text
rewind/<project-hash>/
├── git/
├── sessions/
│   ├── session-a/snapshots.json
│   └── session-b/snapshots.json
└── maintenance/
```

即使按会话拆分，同一会话的多进程写入仍需要协调。清理不得删掉仍被其他会话引用的 Blob。不建议现阶段直接引入数据库。

**验收：** 两个独立 Store 与两个真实进程交错捕获后，所有有效记录都能被新实例读取并恢复；覆盖进程异常退出、旧索引读取、并发清理和同项目不同会话。

### A5. 让自动化测试覆盖生产 Renderer

涉及：[default-mode.ts](../extensions/renderer/default-mode.ts) · [Golden 渲染夹具](../tests/golden/render-cases.ts) · [公开 Renderer 测试](../tests/public-tool-renderer-spike.test.ts)

生产环境在 API 可用时默认使用 `registerToolRenderer`。`isPublicToolRendererTool()` 在 `NODE_TEST_CONTEXT` 下默认走旧路径，当前 Golden 的 `bootDefaultMode()` 也没有注册公开 resolver。仅设置环境变量并不足以改变缺少该 API 的测试桩。

本轮在内存中给夹具补上 resolver 注册，并将其返回值传给真实 `ToolExecutionComponent`。两次运行均读取相同快照，不写回仓库。公开路径的测试结束时还需清理运行中工具的动画。

调研基线（修复前）：

| 夹具路径 | 与当前快照一致 | 不同 |
|---|---:|---:|
| 原有路径 | 36 | 0 |
| 公开路径实验 | 25 | 11 |

| 差异类型 | 数量 | 涉及场景 |
|---|---:|---|
| 工具卡展开 | 4 | Bash、Write、Edit 40/80 列 |
| 工具组展开 | 1 | `tool-group/expanded-120` |
| Compact 运行中 | 2 | 单 Bash、多工具 |
| Compact 展开 | 4 | 失败、单 Bash、多工具、长输出 |

其中 Compact 长输出展开由 17 行变成 7 行。**差异不等于 11 个缺陷。** 有些是空行或布局变化，有些涉及内容和交互，需要逐项明确预期，不应通过批量更新快照掩盖变化。

#### 实施结果

两条路径在同一套夹具上 **36/36 逐字一致，差异 0**。11 处差异的定论：

| 差异 | 根因 | 处理 |
|---|---|---|
| 工具卡展开 4 处 | 公开路径真实缺陷：展开态标题丢 1 格 gutter、正文缺底色 `Box`、尾部少 1 行留白 | 修 `ccstyle-tool.ts`（`renderCall` 公开展开态补 gutter 与首行空行；`withExpandedCardBackground` 改 `Box(1,0)` + `Spacer(1)`；富 diff 展开分支同样包 Box） |
| Compact 运行/展开 6 处、工具组展开 1 处 | 夹具缺口：旧夹具未装生产环境必装的整套补丁（打点段落、default-mode 原型补丁、compact 面板经 `toolOriginalRender` 取下游渲染） | `tests/golden/render-cases.ts` 改为两条路径都在最外层安装同一套补丁；10 份 golden 逐份复核后更新 |

新增护栏：

- `scripts/compare-renderer-paths.ts`：只读双路径对比，输出逐行 diff，`COMPARE_DUMP=<dir>` 可落盘对照。
- `tests/public-render-golden.test.ts`：公开路径与旧路径实时同屏断言，复用同一套 golden，不产生第二套快照。

验证：`npm run ci` 1081 tests / 1080 pass / 1 skip / 0 fail。

**建议测试矩阵：** `Public / Legacy × on / compact / off`。公开路径为主，旧路径验证兼容和回退。额外覆盖点击、Hover、工具组、历史恢复、`/reload`、主题切换、窗口缩放、排除名单、第三方 Renderer 让位，以及测试退出时无残留动画。

**退出条件：** 公开路径具备正式 Golden 与交互测试，11 份差异都已有明确结论，支持的 Pi 版本和真实终端验证通过后，才评估移除 Legacy 路径。

当前状态：正式 Golden 与差异结论已完成；点击/Hover 等交互矩阵、真实终端验证待补。

<a id="performance"></a>

## 五、性能专项

### B1. 限制极端 Write Diff 的同步计算

涉及：[diff-write-render.ts](../extensions/renderer/tool/diff/diff-write-render.ts) · [diff-component.ts](../extensions/renderer/tool/diff/diff-component.ts) · [diff-inline.ts](../extensions/renderer/tool/diff/diff-inline.ts) · [Write Diff 基准](../scripts/benchmark-write-diff.ts)

Myers 在相似文件上的表现很好，但编辑距离很大时仍然昂贵。修复前，默认折叠路径会对同一组新旧内容分别为统计和预览执行 `structuredPatch()`；最终行缓存又把宽度、展开状态、显示模式、配置和 Hover 放进同一组键，外观变化会触发内容重算。下面保留修复前的测量与方案，实施结果见本节末尾。

```text
renderWriteDiffResult
├── countWriteDiffStats         → structuredPatch(context: 0)
└── buildWriteOverwriteEntries → structuredPatch(context: 3)
```

#### 实测结果（修复前）

默认折叠配置，100 列，新旧文件行数相同。每行是带序号的 TypeScript 声明；5% 场景每 20 行改一行，100% 场景每行均改变。预热后取 5 次中位数。宽度变化为 100 → 101 列。以下为组件同步耗时，不含真实终端绘制。

| 单侧行数 | 变化比例 | 首次折叠渲染 | 同状态缓存命中 | Hover 变化 | 宽度变化 |
|---:|---:|---:|---:|---:|---:|
| 200 | 5% | 1.09ms | <0.01ms | 0.80ms | 0.76ms |
| 1,500 | 5% | 8.75ms | 0.01ms | 7.46ms | 8.51ms |
| 1,500 | 100% | 610.96ms | 0.01ms | 634.40ms | 627.35ms |
| 2,100 | 100% | 621.68ms | 0.02ms | 611.98ms | 630.32ms |

#### 第一步：分离内容计算、布局和绘制

```text
新旧内容与文件身份
  → Diff 内容模型：hunks、统计、条目、按需生成的行内差异
  → 布局：宽度、换行、分栏、折叠行数
  → 绘制：主题、提示、Hover
```

- 统计与预览共享一次计算结果，不因 Hover 或 Resize 重新执行 Myers。
- 优先复用单次工具调用已有状态，不新增无界的全局正文缓存。
- 折叠、展开和主题变化仅使相应层失效。按显示预算延迟构建分栏和行内高亮数据。
- 覆盖普通卡片、Compact 标题、待执行预览、超限精确统计等调用入口，避免一个入口降级后另一个入口再次无预算计算。

#### 第二步：给算法设置计算预算

[jsdiff](https://github.com/kpdecker/jsdiff) 已支持 `timeout` 和 `maxEditLength`。以下为**实验参数，不是最终默认值**：

```ts
const patch = structuredPatch("", "", oldContent, newContent, "", "", {
    context: 3,
    timeout: 15,
    maxEditLength: 512,
});
```

| 同一批输入 | 无预算单次算法 | 实验预算 | 是否得到完整补丁 |
|---|---:|---:|---|
| 1,500 行，5% 改动 | 2.87ms | 2.65ms | 是 |
| 1,500 行，100% 改动 | 314.23ms | 15.82ms | 否，提前终止 |
| 2,100 行，100% 改动 | 606.35ms | 15.79ms | 否，提前终止 |

达到预算时可能返回 `undefined`。这不是同等结果的加速，必须显式降级。可先展示可信的前后行数，完整计算由用户按需触发。若计算仍会长时间占用主线程，再评估异步或后台计算，且允许取消。

```text
✓ Write src/generated.ts
  ↳ 2,100 → 2,100 lines · large rewrite
    click to calculate full diff
```

**验收目标：** 极端覆盖写首次折叠 <30ms，允许降级；Hover <2ms；内容不变时 Hover 和 Resize 的新增 Myers 调用次数均为 0；正常小 Diff 保持准确统计、布局和着色。

#### 实施结果

根因两条，都在 `diff-write-render.ts`：

1. 默认折叠路径对同一组新旧内容跑两次 Myers：`countWriteDiffStats(context: 0)` 取计数，`buildWriteOverwriteEntries(context: 3)` 取预览行。
2. 行缓存键包含宽度、展开态、显示模式和 Hover，外观一变就 miss，于是每次 Hover/Resize 都整段重算。

改为一次计算、组件级复用：

```text
computeWriteOverwriteDiff(oldLines, newLines, budget?)
  → { entries, added, removed }     // 预览行与计数同源
renderWriteDiffResult
  └── getCollapsedPreview()          // 组件级 memo，宽度/Hover 变化复用
```

- 折叠首屏带预算（`timeout: 15`、`maxEditLength: 512`）。超预算返回 `undefined`，提示行降级为 `↳ 1,500 → 1,500 lines · large rewrite · click to show more`，不再为拿计数补跑第二次 Myers。
- 展开、点击等用户动作仍走无预算调用，完整补丁与原有行为一致。
- `countWriteDiffStats` 保持精确、不加预算：它是 Compact 单行标题与既有测试的对外口径，已不在折叠首屏路径上。

| 场景（1,500 行，100% 覆盖写，100 列） | 修复前 | 修复后 |
|---|---:|---:|
| 首次折叠渲染 | 421.1ms（本机同脚本） | 15.1ms |
| Resize 换宽度 | 整段重算 | 新增 Myers 0 次（测试断言） |
| Hover 变化 | 整段重算 | 新增 Myers 0 次，重渲染 <10ms（测试断言） |

上表“修复前”为本机同脚本测量，与上文 610.96ms 基线属同一场景、不同机器与时段，不做跨表换算。展开态未加预算，官方基准 1,500 行 `render(120)` 仍为 63.3ms。

回归保护（`tests/write-diff-myers.test.ts`）：

- 极端覆盖写：首屏只跑 1 次 Myers、命中降级文案、耗时 <200ms。
- 同组件换宽度、切 Hover：`writeDiffComputeCounters.overwriteMyersCalls` 增量必须为 0。
- 普通覆盖写：折叠行仍显示 `+2 -2` 精确计数。

验证：`npm run ci` 1085 tests / 1084 pass / 1 skip / 0 fail。

### B2. 将 Shadow Git 维护移出工具等待链路

涉及：[snapshot-git.ts](../extensions/feature/rewind/snapshot-git.ts) · [快照测试](../tests/rewind-snapshot.test.ts)

当前达到 50 回合保留上限后，新增回合会在捕获路径中等待过期引用清理、`git reflog expire` 和 `git gc --prune=now`。`tool_call` 会等待捕获结束，因此维护耗时会直接推迟编辑工具执行。

#### 实测结果（修复前）

临时项目连续捕获 65 个回合，每回合首次触碰一个约 1KiB 的已有文件。首次初始化 16.18ms，后续结果如下：

| 阶段 | 样本数 | P50 | P95 |
|---|---:|---:|---:|
| 第 2–50 回合 | 49 | 11.08ms | 13.01ms |
| 第 51–65 回合 | 15 | 85.44ms | 104.25ms |

达到上限后中位延迟约为之前的 7.7 倍。后半段样本量有限，适合定位问题，不能作为跨平台保证。

#### 建议

```text
工具调用前：捕获基线 → 保存 Blob 和引用 → 原子提交索引 → 返回
后台维护：合并清理请求 → 检查存活引用 → 清理过期记录和引用 → 按条件 GC
```

- 写前基线仍必须在工具执行前可靠保存，不能把整个快照工作都移到后台。
- 每项目同时最多一个维护任务；空闲执行并设最小间隔，与索引写入使用一致的并发协调。
- 采用保留宽限期，不在每次淘汰记录时立即清理所有未引用对象。[Git GC 文档](https://git-scm.com/docs/git-gc) 明确提示 `--prune=now` 与并发写入同时发生的风险。
- `runGitRaw()` 当前的通用超时分支只结束 Promise。应与初始化分支统一，超时后终止子进程并验证无残留。
- 维护失败不阻断正常编辑，但必须保留可诊断状态，下一次维护可以重试。

**验收目标：** 同机小文件场景超过 50 回合后 P95 <25ms；工具等待链路不运行完整 GC；无重叠维护、无丢失快照，不触碰目标项目 Git 元数据。

#### 实施结果

- 捕获路径只保留两件事：写 blob/引用，以及**一次事务**删除淘汰回合的引用（`update-ref --stdin`）。`reflog expire` 与 `gc --prune=now` 移出等待链路。
- 后台维护单飞：同一实例最多一个任务，期间请求合并成一次补跑；最小间隔 30s；淘汰后先等 2s 空闲再启动，避免与紧接着的捕获抢项目锁。
- `gc --prune=now` 仍与捕获共用项目锁：刚写入、尚未建引用的 blob 不会被并发回收。
- `runGitRaw()` 超时分支改为先 `SIGKILL` 再 reject，与 `git init` 分支一致。
- 新增 `flushMaintenance()` 供测试与诊断等待后台任务；正常调用方不依赖。

同机复测（`scripts/benchmark-snapshot-capture.ts`，65 回合，约 1KiB 文件）：

| 阶段 | 样本数 | 修复前 P50 / P95（本文基线） | 中间态 P50 / P95 | 最终 P50 / P95 |
|---|---:|---|---|---|
| 第 2–50 回合 | 49 | 11.08 / 13.01ms | 8.11 / 9.88ms | 8.58 / 10.85ms |
| 第 51–65 回合 | 15 | 85.44 / 104.25ms | 20.64 / 76.38ms | 12.36 / 17.81ms |

“中间态”是只把 gc 移出、仍逐个删除引用的版本；“最终”含批量删引用与 2s 防抖。收尾 `flushMaintenance()` 耗时 68.24ms，不在工具等待链路上。跨机器数值只作方向参考。

回归保护（`tests/rewind-snapshot.test.ts`）：淘汰回合的引用在捕获内同步消失（`for-each-ref` 只剩 2 个），`hasTurn("u1")` 为 false；`flushMaintenance()` 之后旧 blob 已无法 `cat-file -e`。

### B3. 改进高频流式输出调度

涉及：[stream-throttle.ts](../extensions/renderer/stream-throttle.ts) · [节流测试](../tests/stream-throttle.test.ts) · [流式渲染调研](./STREAMING-STABLE-TAIL.md)

默认 `streamThrottleMs = 100`。修复前，合并 8 帧后进入 250ms CatchUp 窗口，窗口内的后续更新会直接通过；高速输入时节流效果明显减弱。下面保留修复前的测量与方案，实施结果见本节末尾。

使用合成时钟模拟 1 秒流式输入，统计进入下游 `updateContent()` 的次数，不包含最后一帧。**这是调用次数，不是真实终端 FPS。**（修复前基线）

| 输入间隔 | 输入次数 | 下游更新次数 |
|---:|---:|---:|
| 40ms | 25 | 9 |
| 16ms | 63 | 9 |
| 10ms | 100 | 76 |
| 5ms | 200 | 168 |
| 2ms | 500 | 468 |

**建议：** 只保存最新待显示快照，依据等待时间、输入压力和最近一次绘制耗时决定是否提交。进入追赶状态时缩短间隔，但仍限制刷新频率，不将整个窗口改为逐帧直通。

| 状态 | 初始实验策略 |
|---|---|
| 首帧与短回复 | 首帧直通，后续低延迟显示 |
| 正常输出 | 80–100ms 合并 |
| 高频输出 | 40–60ms 批量追赶，设置退出阈值和冷却期 |
| 超长回复 | 根据实测渲染成本降低更新频率 |
| 最终帧 | 立即通过并取消旧的待更新内容 |
| 用户交互 | Hover、展开、主题切换等非流式操作立即处理 |

保留 `streamThrottleMs: 0` 的关闭语义。工具调用识别、Thinking 计时和执行事件不能因合并绘制而丢失。

**验收目标：** 默认配置下每秒 200 次合成输入时，下游更新约 10–25 次；最终内容逐字一致，末帧立即通过，短回复不出现明显延迟。同步修改现有将 CatchUp 窗口逐帧直通视为预期行为的测试。

#### 实施结果

根因：catch-up 期间把“不等窗口”实现成了“每帧直通”——`inCatchUp` 一旦为真，`backlog` 恒真，积压期间每个 `message_update` 都会渲染，高频输入时节流形同虚设。

改法（Codex Smooth/CatchUp 的滞回版）：

- 正常节奏按 `streamThrottleMs`；积压 ≥30 帧进入 catch-up，改用 40ms 间隔，仍只画最新快照，不逐帧回放。
- 退出条件独立：至少保持 250ms 且积压 <10 帧才回 smooth，避免阈值附近来回切换。
- 首帧立即渲染；`isStreaming !== true` 一律直通并取消 pending，末帧不延迟。
- 只合并 `updateContent`，工具识别与 Thinking 计时不经过这里。

同机复测（`scripts/benchmark-stream-throttle.ts`，合成时钟 1 秒，`streamThrottleMs = 100`）：

| 输入间隔 | 输入次数 | 修复前下游更新 | 修复后下游更新 |
|---:|---:|---:|---:|
| 40ms | 25 | 9 | 10 |
| 16ms | 62 | 9 | 10 |
| 10ms | 100 | 76 | 11 |
| 5ms | 200 | 168 | 11 |
| 2ms | 500 | 468 | 24 |

脚本口径含末帧，与上文“不含末帧”的旧表相差 1 次。2ms 档仍会进入 catch-up（40ms 间隔），所以是 24 次而不是 10 次。

回归保护（`tests/stream-throttle.test.ts`）：catch-up 窗口内 10ms 时到达的帧仍被合并（不逐帧直通）、40ms 后补帧、保持窗口结束回到 smooth；5ms × 200 帧合成输入下游更新落在 10–26 次且最终内容为末帧。

现阶段不重写 Markdown Lexer。稳定前缀与活动尾部的完整拆分优先等待 Pi 提供合适能力。

### B4. 优化 Ctrl+O 会话浏览层

涉及：[transcript-mode.ts](../extensions/renderer/transcript-mode.ts) · [transcript-scope.ts](../extensions/renderer/transcript-scope.ts) · [会话浏览测试](../tests/transcript-mode.test.ts)

`TranscriptView.render()` 目前先遍历所有项目，调用各自的 `render(width)`，逐行清理标记，最后切出可见行。已有的副本复用不能消除这部分逐帧遍历。

实验使用 100 列、40 行终端，正文可见 38 行（下表为修复前基线，含真实 Markdown / Diff / 高亮的宿主成本）。合成组件各自直接返回 5 行预生成文本，预热 5 帧后执行 50 次滚轮操作。未包含真实 Markdown、Diff 和高亮成本。

| 总内容行数 | 每帧子组件调用 | P50 | P95 |
|---:|---:|---:|---:|
| 1,000 | 200 | 0.119ms | 0.255ms |
| 10,000 | 2,000 | 0.874ms | 1.062ms |
| 50,000 | 10,000 | 5.039ms | 7.361ms |

**建议按两步实施：**

1. 缓存浏览项的稳定标识、内容版本、宽度、测量高度、清理后的行和用户消息位置。纯滚动不重新收集整个会话；消息、主题或宽度变化时按需失效。
2. 维护累计高度索引，二分定位首个可见组件，只绘制视口和少量缓冲区域。保留顶部可见内容锚点和底部跟随语义，必要时再引入高度估计。

```text
Item A    0–9
Item B   10–49
Item C   50–59
Item D   60–129
...
```

**验收目标：** 50,000 行合成场景纯滚动 P95 <2ms；工作量主要随视口而非总历史长度增长；不影响全文访问、选区复制、前后用户消息跳转、窗口缩放和自动跟随。

本项只改扩展自有浏览层，不重复改造 Pi 主屏。

#### 实施结果

根因有两层：

1. `items()` 每帧都调 `collectTranscriptItems()`，会把工具卡与回复重新 clone 一遍；
2. 拿到 items 后对每一项无条件 `render(width)`，拼出整屏行数组，最后只切走视口那 40 行。滚动一帧的成本与总历史长度成正比。

改法（先缓存整屏，再做视口切片）：

- 新增 `signature` 选项：`transcriptSignature(container)` 只读组件字段（子组件身份、助手正文长度与 streaming 标志、工具展开态与结果长度、工具组成员），不触发 render。签名不变就不重新收集浏览项、也不重新渲染。
- `TranscriptView` 缓存整屏行、prompt 行号与构建时间；纯滚动只做 `lines.slice(scrollTop, scrollTop + bodyHeight)`。
- 失效条件：宽度变化、签名变化、`invalidate()`、以及 500ms 兜底刷新（覆盖签名未跟踪的组件）。
- 用户滚动后 300ms 静默期内不重建：滚动中内容变化先沿用旧帧，停手后再刷新，避免流式输出期间边滚边整屏重排。
- 未提供 `signature` 的调用方保持旧行为（每帧重排），兼容既有测试与直接构造 `TranscriptView` 的场景。

同机复测（`scripts/benchmark-transcript-browse.ts`，120 列 × 40 行，50 次滚轮）：

| 总行数 | 项目数 | 每帧重排 P50 / P95（修复前） | 签名缓存 P50 / P95 |
|---:|---:|---:|---:|
| 1,000 | 200 | 0.079 / 0.148ms | 0.009 / 0.013ms |
| 10,000 | 2,000 | 0.535 / 0.666ms | 0.006 / 0.006ms |
| 50,000 | 10,000 | 2.805 / 3.289ms | 0.006 / 0.007ms |

合成组件只返回 5 行纯文本，所以这里的“修复前”也低于文档上方含真实 Markdown 的 5.039 / 7.361ms 基线；有效口径是同脚本内的前后对比。

回归保护（`tests/transcript-mode.test.ts`，22 项通过）：签名不变时纯滚动不触发子组件 render（200 项，计数恒为 200）；签名变化后重建；滚动静默期内延后、停手后刷新；签名随助手正文长度与工具展开态变化。

真实终端（pi 1.10.0 / 120×46 / fullscreen）：用 `!seq 1 N` 堆出 50+ 行后按 Ctrl+O，底部提示 `Showing detailed transcript (100%)`；连按 `k` 后变为 `(91%)` 且顶部内容上移，滚动、提示行、esc 退出均正常。

未做：独立累计高度索引（前缀和 + 二分）。当前实现保留整屏行数组，切视口本身是 O(视口)，索引只在“不保留全部行”的实现里才有意义；收益主要来自“不重渲染”，已达成。

### B5. 减少状态栏启动与统计成本

涉及：[statusline/index.ts](../extensions/feature/statusline/index.ts) · [git.ts](../extensions/feature/statusline/git.ts) · [usage.ts](../extensions/feature/statusline/usage.ts) · [pr.ts](../extensions/feature/statusline/pr.ts)

#### Git 初始采集重复

修复前，`session_start` 先等待 `collectGitStatus()`，随后 `startGitPoller()` 又立即采集一次。使用独立非 Git 临时目录、模拟 UI，在启动后 180ms 内记录的 Git 子进程如下（修复前基线）：

| `gitPolling` | 实测调用数 | 调用序列 |
|---|---:|---|
| `full` | 6 | `status`、`diff`、`rev-parse` 各执行两次 |
| `branch` | 2 | `branch` 两次 |
| `off` | 3 | `status`、`diff`、`rev-parse` 各一次 |

`off` 目前表示不做后续轮询，仍保留启动快照。不要在未说明的情况下将它改成另一种语义。

**建议：** 先安装 Footer，再后台采集唯一一次初始快照。沿用现有单任务采集、指数退避和工具结束刷新，过滤明确只读的工具事件；对可能改变文件的命令保留刷新。明确轻量档和关闭档是否仍查询 PR。异步结果必须确认所属会话仍有效。

**验收目标：** 默认启动采集从 6 个 Git 进程降到 3 个或更少，分支档从 2 个降到 1 个；慢 Git 不阻塞 Footer 首次显示；切换会话后不再刷新旧工作目录。

#### 实施结果

根因：`session_start` 先 `await collect(ctx.cwd)`，随后 `startGitPoller()` 的立即拍再采一次；`full` 档每次采集是 `status` / `diff` / `rev-parse` 三个进程，于是启动固定 6 个。

改法：删掉前置的 `await collect()`，让轮询的立即拍成为唯一一次启动采集；`off` 档保留启动快照语义，但改为后台采集（同样不阻塞首屏）。Footer 在采集前安装，快照到达后经 `rerender()` 重绘；轮询的首次 `onUpdate` 发生在 `setFooter` 之后，不会丢首屏刷新。

同机复测（`tests/statusline-startup-git.test.ts`，PATH 前置 `git` shim 计数，启动后 300ms）：

| `gitPolling` | 修复前 | 修复后 |
|---|---:|---:|
| `full` | 6 | 3 |
| `branch` | 2 | 1 |
| `off` | 3 | 3 |

`off` 语义未变（启动快照 + 不轮询），只是采集从阻塞变成后台。未做“过滤只读工具事件”的进一步收敛：`refreshIfIdle` 单飞 + 指数退避已限制成本，按工具事件分类收益不明且容易漏掉改文件的命令。

#### Context Usage 估算

当前缓存失效时调用 `ctx.getContextUsage()`，还可能调用 `buildSessionProjection()` 估算本地用量，修正部分 Provider 漏报。这与 `usage.ts` 中的会话累计费用、Token 增量缓存不是同一条路径。

- 保留用量修正逻辑，先测量实际 Footer 渲染时的投影构建次数。
- 区分模型切换、消息变化、工具集变化和纯 UI 定时刷新。
- 同一份可信的本地估算可以复用，不能因为计时器每秒刷新就重扫历史。
- 保留 `/context`，不通过删除上下文检查功能换取性能。

<a id="architecture"></a>

## 六、架构与上游兼容

### 6.1 明确 Runtime 与状态归属

项目已经使用 `Symbol.for`、`globalThis`、`WeakMap` 和 [PatchRegistry](../extensions/utils/patch-keys.ts) 管理跨模块状态。问题不在于使用这些机制，而在于不同生命周期的状态需要清楚的所有者和释放规则。

| 生命周期 | 适合持有的状态 |
|---|---|
| 进程 | 共享补丁注册表、Shiki 初始化 |
| Runtime | 补丁所有者、Renderer 路由和兼容能力 |
| Session | 组件索引、状态栏、监听器、轮询与定时器 |
| Round | Compact 回合、工具统计、Token 速率 |
| Component | 渲染缓存、展开状态、关联的交互视图 |
| Frame | 命中区域、当前布局、临时标记 |

不引入大型状态管理框架。逐步给跨会话任务补齐所有权和取消逻辑，尤其要避免旧 Runtime 清理新 Runtime 的补丁，或 Headless 子运行时接管父 TUI。

**验收场景：** `/reload` 连续 20 次、`/resume`、`/tree`、`/fork`、`session_compact`、regular 与 fullscreen 切换、Headless Subagent。确认不重复绑定事件、不残留 Hover、不重复轮询、不继续驱动已卸载组件动画。

#### 实施结果（RSS + heap snapshot，未修复）

`/reload`×20 的 RSS 变化，同一台机器、同一目录、120×46 终端，每个会话启动后静置 12–14 秒再开始：

| 运行 | 起始 RSS | 20 次后 | 增量 | 每次约 |
|---|---:|---:|---:|---:|
| `pi --no-extensions`（核心） | 106,964 KB | 126,268 KB | +19.3 MB | 1.0 MB |
| `pi -ne -e ./extensions/index.ts`（仅本扩展） | 150,156 KB | 240,168 KB | +90.0 MB | 4.5 MB |
| 仅本扩展复测（每 5 次采样） | 188,352 KB | 258,944 KB | +70.6 MB | 3.5 MB |
| 默认 5 个扩展 | 246,192 KB | 326,200 KB | +80.0 MB | 4.0 MB |

复测采样：188,352 → 208,392 → 226,480 → 241,468 → 258,944 KB，线性，没有收敛迹象。

**heap snapshot**（`NODE_OPTIONS=--heapsnapshot-signal=SIGUSR2`，Node 22，仅本扩展，真实 agent dir）：起始 RSS 149,696 KB，20 次后 481,696 KB；两份快照 47.7 MB / 107.4 MB。

- `self_size` 合计 76,121 KB → 116,822 KB（+40.7 MB）。
- 每次重载遗留约 346 个 `object:Module`（+6,920），以及 173 组 `jiti` 闭包（`evalModule` / `import` / `esmResolve` / `require` / `resolve` / `transform` / `paths`，各 +3,460）。
- 其他增长（KB）：`Context` +51,682、`FeedbackCell` +56,779、拼接字符串 +49,873、`Object` +46,777、`Array` +32,235、`AccessorPair` +21,474、`PropertyArray` +19,993、`JSProxy` +16,960。
- `Module` 的一阶持有者：`Object` 7,382、`Context` 6,967、`Array` 3,999、`Module` 3,817、`JSProxy` 3,292。
- 保留链（深度 ≤16）378 种，主流形态是 `Module ← Object ← Context ← esmResolve ← PropertyArray ← closure ← Module` 的模块图自环，16 跳内没有到达 GC 根，**无法据此定责**。

**对照实验**（均为真实 TUI，20 次 `/reload`）：

| 变体 | 增量 | 每次约 |
|---|---:|---:|
| 最小扩展（空函数，无 import） | +18.0 MB | 0.9 MB |
| 静态 `import { codeToANSI } from "@shikijs/cli"`，不注册 handler | +18.4 MB | 0.92 MB |
| 同上 + 一个 `pi.on` handler | +17.8 MB | 0.89 MB |
| 本扩展 + 临时 agent dir（最小配置） | +22 MB | 1.1 MB |
| 本扩展 + 临时 agent dir + `mode:on` | +25 MB | 1.25 MB |
| 本扩展 + 临时 agent dir + statusline on | +7 MB | 0.35 MB |
| 本扩展 + 临时 agent dir + 真实配置副本 | +24 MB | 1.2 MB |
| 本扩展 + 真实 agent dir | +70.6 MB | 3.5 MB |

结论：

- 扩展侧增长可复现且线性，但量级强依赖 agent dir：同一份代码在临时 agent dir 只有 0.35–1.25 MB/次，在真实 agent dir 是 3.5 MB/次。
- 加载重模块、注册 handler 本身不导致增长（0.89–0.92 MB/次，与核心同级）。
- 快照确实显示每次重载遗留一整份模块图，但保留链是模块图自环，没有指向外部持有者；既不能判定为扩展代码缺陷，也不能判定为 pi 核心缺陷。
- 按“先复现、再修根因”，不改 dispose 路径。

诊断工具（已入库）：`scripts/analyze-heapsnapshot.ts`（快照差异）、`scripts/heap-retainers.ts`（一阶持有者）、`scripts/heap-chains.ts`（到根的保留链）、`scripts/heap-retaining-path.ts`（BFS 真实最短保留路径）、`extensions/utils/leak-probe.ts`（`CCSTYLE_LEAK_PROBE=1` 时按 session 事件记录资源直方图 / globalThis 槽位 / 模块缓存 / heapUsed，默认零开销）。

#### 实施结果（修复后）

按「先复现、再修根因」推进到定位，本扩展侧两处真实缺陷已修；用户环境剩余增长证实来自外部脚本。

| 阶段 | 每次 `/reload` | 依据 |
|---|---:|---|
| 修复前（真实 agent dir） | 3.5 MB | `/reload`×20 RSS 线性 |
| `loaded-stats` 改 `noExtensions: true` + `packageManager.resolve()` 后 | 1.1 MB | `/loaded` 不再 jiti 加载全部扩展模块 |
| 再拆 `compact-thinking` 残留包装器后（`-ne`，仅本扩展） | 0.146 MB | `unwrapCompactThinkingPrototype()` + 回归测试 |
| 干净 agent dir、无 `-ne`、仅本扩展 | 0.171 MB | 与空扩展基线（约 0.12）同级 |

两处根因：

1. `collectLoadedStats` 用 `new DefaultResourceLoader({ cwd, agentDir })` 时默认 `noExtensions: false`，每次 `/loaded` 都会 jiti 载入并保留整份扩展模块图。改为 `noExtensions: true`，扩展清单走 `packageManager.resolve()`（只读 `settings.json` 里的包声明），不再执行任何扩展模块。
2. `compact-thinking` 的 `session_shutdown` 注册在渲染层之前，执行时 `updateContent` 外层还包着 `stream-throttle` / `dotted` / `compact` 包装器，原逻辑只能跳过恢复，导致每次 `/reload` 多留一层旧闭包及其模块图。渲染层 shutdown 后调用 `unwrapCompactThinkingPrototype()`，沿 `PROTOTYPE_ORIGINAL_KEY` 一路剥到真正的原始实现。

**剩余 1.1 MB/次不在本扩展。** 二分到「本扩展 + `~/.pi/agent/extensions/model-menu.js`」组合：`-ne` 下 1.164 MB/次；把该脚本的 24h `setInterval` 在 `session_shutdown` 里 `clearInterval` 后降到 **0.169 MB/次**。机制：未清理的 interval 回调闭包持有 `pi`（旧 `ExtensionAPI`）→ 旧 `ExtensionRunner` → 旧扩展列表 → 本扩展整份模块图。

结论：本扩展的 `/reload` 增长已从 3.5 MB/次降到 0.15 MB/次量级，≤1.5 MB 目标达成。外部扩展脚本的同类问题由 P1 Runtime owner 层（`runtime.on` / `runtime.timer`）提供统一释放入口后，可作为对第三方的规范要求，不再逐个打补丁。

**真实环境复测（12 次 `/reload`，每档独立进程）**：

| 配置 | MB/次 |
|---|---:|
| 真实配置（4 个包 + 自动发现的 `model-menu.js`） | 2.075 |
| 真实配置，移走 `model-menu.js` | 2.061 |
| `-ne`：`pi-freeflow` + 本扩展 | 1.826 |
| `-ne`：`pi-freeflow` + 最小探针扩展 | 0.806 |
| `-ne`：仅本扩展 | 0.146 |

真实环境剩余约 2 MB/次的主因是 `pi-freeflow`：它持有旧 `ExtensionRunner`，连带保留同一 runner 里本扩展的模块图（1.826 − 0.806 ≈ 1.0 MB）。`model-menu.js` 在真实环境只占约 0.1 MB（单独环境下 1.164 → 0.169 才显著）。两项都不在本仓库，本扩展侧已无可修项。

未覆盖：`/resume`、`/tree`、`/fork`、regular↔fullscreen 切换、Headless Subagent 的同一套压测。

### 6.2 收敛 Compact 回合管理（C4）

[compact-mode.ts](../extensions/renderer/compact-mode.ts) 目前 1,832 行，包含组件跟踪、回合归属、尾行挂载、活动槽位、展开面板、历史回放和收尾。源码中存在多处遍历 `trackedToolComponents` 及查找关联 Assistant 消息的逻辑，尚未量化其在真实使用中的占比。

**第一步：先测量，再决定是否维护索引。** 候选映射为 `toolCallId → ToolComponent`、`toolCallId → CompactRound`、`AssistantComponent → CompactRound`。挂载、重放、切换会话、组件替换和卸载时必须同步失效。没有明确收益就不增加常驻索引。

**第二步：以状态转换测试说明回合边界。**

```text
Idle → Streaming ⇄ ExecutingTools → Settling → Settled
                ↘ Aborted / Failed / Detached
```

区分消息完成、工具完成、单次 Agent 运行结束、最终落定、用户中断和历史回放。保留 `agent_settled` 作为最终收尾依据，避免重试或排队续跑时提前结束。明确 `edit`、`write`、`ask_user_question` 的独立展示边界，避免与最终 Agent 摘要重复计数。

**第三步：仅在测试稳定后按职责拆分。** 候选为回合状态、生命周期、组件索引三个小模块。保留已有 `compact-card.ts`、`compact-live.ts`、`compact-summary.ts` 和 `compact-tool-lines.ts` 的边界；不因文件行数而强拆。

#### 实施结果

先测量，未改实现。

扫描点与频率（`extensions/renderer/index.ts` + `compact-mode.ts`）：

| 入口 | 触发时机 | 成本 |
|---|---|---|
| `collectMountedComponents`（经 `refreshCompactModeComponents`） | `session_start` / `session_compact` / `session_tree`，每次 1–2 遍 | 整树遍历 |
| `tailContainerOf` / `containerOfHost` | 新组件并入回合、尾行挂载、位置同步 | 优先读缓存的 `container` 或分组父指针，失效才整树遍历 |

这些都在会话事件或组件并入路径上，没有进入每帧渲染：滚动、打字、流式更新走的是已缓存容器，成本与历史长度无关。

基准（`scripts/benchmark-compact-scan.ts`，`npm run bench:compact`，200 次采样）：

| 消息数 | 节点数 | 全树遍历 P50 / P95 | 找父容器 P50 / P95 |
|---:|---:|---:|---:|
| 200 | 602 | 0.020 / 0.055ms | 0.001 / 0.002ms |
| 1,000 | 3,002 | 0.141 / 0.205ms | 0.001 / 0.001ms |
| 3,000 | 9,002 | 0.605 / 0.927ms | 0.001 / 0.001ms |

“找父容器”只测了命中路径：anchor 的父容器就是 chatContainer，遍历到第二层即返回。目标不在树里时退化为整树遍历，成本同上表第一列。

结论：3,000 条消息（远超单会话常见规模）下，一次整树扫描仍在 1ms 以内，而每个会话事件只发生个位数次。按方案自己的规则（没有明确收益就不增加常驻索引），**不引入 `toolCallId → ToolComponent` / `AssistantComponent → CompactRound` 常驻索引**：索引要在挂载、重放、会话切换、组件替换、卸载五处同步失效，风险高于收益。

未做：第二步状态转换测试的完整矩阵（`Idle → Streaming ⇄ ExecutingTools → Settling → Settled` 及 Aborted / Failed / Detached），以及第三步按职责拆分。两者都属于 2.1.0 的结构性工作，需要独立回合，不在本次范围。

### 6.3 减少私有 API 依赖，修正诊断（C1）

涉及：[pi-internals.ts](../extensions/compat/pi-internals.ts) · [fullscreen-detect.ts](../extensions/utils/fullscreen-detect.ts) · [diagnostics.ts](../extensions/config/diagnostics.ts) · [上游漂移记录](./UPSTREAM-DRIFT-WATCH.md)

| 类型 | 例子 | 处理方式 |
|---|---|---|
| 已有公开 API | Tool Renderer | 优先迁移，先补齐生产路径测试 |
| 官方提供部分能力 | Editor、Footer | 公开接口优先，验证与其他扩展的组合 |
| 暂无完整公开 API | Compact 分组、Thinking | 保留受控补丁、能力探测与降级 |
| 上游已优化 | Fullscreen 纯滚动 | 避免重复实现和不必要的全量失效 |
| 历史兼容逻辑 | Legacy Renderer | 明确最低支持版本和退出条件后再移除 |

Pi 1.10 的主屏补丁安装在 `MAIN_SCREEN_PREPARE_FRAME_PATCH`，但当前诊断仅检查 `MAIN_SCREEN_DO_RENDER_PATCH`。修复前本机对照结果：

```text
prepareFrame installed: true
/ccstyle diag: main screen do-render: —
```

建议诊断同时报告实际 API 路由和补丁状态，区分“使用公开接口，无需此补丁”“已安装”“缺失后降级”和“被其他扩展接管”。同步修正 `PATCH_BETS` 中的主屏依赖说明。

```text
Renderer
  Tool renderer      Public API
  Assistant          Patched
  Compact            Active
  Main screen        prepareFrame
  Mouse              Fullscreen native bridge
  Footer             Statusline
```

#### 实施结果

根因：`PATCH_SLOTS` 里主屏那一行只登记了 `MAIN_SCREEN_DO_RENDER_PATCH`，而 1.10 实际装在 `MAIN_SCREEN_PREPARE_FRAME_PATCH`，于是补丁装了也显示 `—`。

改法：

- diag 新增 `main screen: installed (prepareFrame) / installed (applyLineResets) / —`，按实际挂点报告，不再让“换了挂点”看起来像“没装”。
- `PATCH_BETS` 主屏依赖说明改为 `pi ≤1.9 applyLineResets；1.10+ prepareFrame + previousLines / previousHeight / previousViewportTop`。
- 回归：`tests/diagnostics.test.ts` 断言安装 prepareFrame 后输出 `installed (prepareFrame)`，且不再出现旧标签 `main screen do-render`。

未做“公开接口 / 已安装 / 缺失降级 / 被接管”四态细分：当前只有“装与没装”两种可观测状态，四态需要额外探测面，收益不足。

### 6.4 选择性同步上游修复

[VENDOR.md](./VENDOR.md) 记录了同步至上游 `v1.0.25` 的历史。上游 `v1.0.26` 包含订阅标记和工具渲染懒挂载重入修正。本 fork 已独立调整订阅标记，公开 Renderer 也绕过了部分旧逻辑。Legacy 路径是否仍需重入保护，应通过针对性测试判断。

参考：[上游 Releases](https://github.com/minuque/pi-cc-extensions/releases) · [Issue #107](https://github.com/minuque/pi-cc-extensions/issues/107) · [v1.0.26 default-mode.ts](https://github.com/minuque/pi-cc-extensions/blob/v1.0.26/extensions/renderer/default-mode.ts)

建议每次按“上游差异 → 当前路径是否仍存在 → 本地复现 → 最小移植 → 回归验证 → 更新台账”推进。对于 [上游 Compact 残帧 #108](https://github.com/minuque/pi-cc-extensions/issues/108)，已有历史修复记录，不能仅凭旧报告推断当前 fork 仍有同样问题。

<a id="experience"></a>

## 七、配置与用户体验

### 7.1 建立一致的配置来源（C2、C3）

涉及：[config.ts](../extensions/config/config.ts) · [panel.ts](../extensions/config/panel.ts) · [状态栏配置](../extensions/feature/statusline/config.ts) · [CONFIG.md](./CONFIG.md) · [中文 README](../README.md) · [英文 README](../README.en.md)

| 项目 | 当前数量 |
|---|---:|
| 主配置默认键 | 62 |
| 面板可见项 | 20：9 项 Essentials，11 项高级设置 |
| 面板分组 | 7 |
| 独立状态栏配置键 | 3：`enabled`、`showWorktree`、`gitPolling` |

面板的 `enableStatusline` 来自独立配置，不属于 62 个主配置键。`rewindCodeSnapshots` 在主配置中有效，但不在面板白名单内。当前说明文档和实现存在以下差异：

- `diffIndicatorMode` 实际为 `bars / classic / none`，文档中的 `signs` 经规范化回退成 `bars`。
- README 部分位置仍将 Essentials 标为 10 项，或引导用户在面板中寻找已隐藏的键。
- 文档中的最低兼容版本、开发依赖版本、实际验证版本需要分别说明，不能仅凭开发依赖推断最低版本。
- 两份渲染样例仍标记为 1.8.0；更新时应先确认使用了预期的 Renderer 路径。
- 临时无效 JSON 实验中，加载回退到默认 `on`，但 `consumeConfigLoadError()` 未返回警告。应检查 `config = loadConfig()` 与错误变量初始化顺序，补充启动只提示一次的测试。

**建议：** 先自动核对默认值、枚举、面板可见性和文档示例，再决定是否提取统一配置元数据。明确“面板隐藏但仍生效”与“真正废弃”的区别。修复损坏配置提示时，不自动覆盖用户的原始文件。

#### 实施结果

根因：`let lastConfigLoadError` 声明在 `export const config = loadConfig()` 之后。模块求值时 `loadConfig()` 命中损坏 JSON 分支并给该变量赋值，此时它还在 TDZ，赋值抛 `ReferenceError` 被外层 `catch {}` 吞掉；随后声明语句把值初始化成 `null`。结果是文件损坏确实回退默认 `on`，但启动警告永远为空。

改法：把变量声明移到 `config` 之前（加注释说明顺序不可换）。回归 `tests/config-load-error.test.ts` 用子进程隔离加载损坏配置，断言 `consumeConfigLoadError()` 首次返回含文件名与“无法解析”的字符串、第二次为 `null`、`config.mode === "on"`。

未改行为：损坏文件仍不覆盖，用户修好后下次启动不再提示。

C3 文档漂移（同批修正）：

- `diffIndicatorMode` 枚举 `signs` → `classic`（`docs/CONFIG.md` 与两份 README 的示例注释）。代码侧 `DIFF_INDICATOR_MODES` 一直是 `bars / classic / none`。
- `README.md` 能力表 `Essentials（10 项）` → `（9 项）`，与面板实测 9 项一致。
- 渲染样例改由 `npm run docs:tool-render` 重新生成：diff 只有版本行 `1.8.0` → `2.0.0-rc.1`，说明正文仍与生成器输出一致。
- 主配置默认键实测 `Object.keys(DEFAULT_CONFIG).length === 62`，文档数字无需改。

### 7.2 保留精简的设置面板

不把全部 62 个键搬回面板。常用设置围绕渲染密度、Diff 风格、Thinking、实时预览、状态栏和启动头。缓存容量、刷新频率、算法预算和轮询退避优先通过合理默认值、自动降级和诊断处理，不要求普通用户调参。

### 7.3 统一工具卡信息层级

一级显示做了什么，二级显示结果，三级按需展开详情。示意：

```text
✓ Read extensions/renderer/index.ts
  ↳ 529 lines

⠋ Bash npm run ci                              8.2s
  ↳ Running tests…

✗ Bash npm run ci                             12.4s
  ↳ 2 tests failed · show output
```

统一单卡、工具组、Compact 和 Subagent 通知的语义。避免标题与正文重复显示增删统计、耗时或状态。用户主动中断、取消、拒绝与真实错误使用不同的视觉权重。保持可点击提示与实际命中区域一致。

### 7.4 主题与可访问性

当前六套主题已经覆盖基本场景，不优先增加数量。重点检查浅色 Diff、高对比度主题、256 色终端、无 Nerd Font、SSH/tmux 慢终端、减少动画开关、中英文和组合字符混排。逐步审查硬编码成功色、Context 色块和 Spinner 颜色，优先复用主题语义槽位。

<a id="engineering"></a>

## 八、测试与工程体系

### 8.1 增加终端级回归验证

组件输出正确不代表终端最终画面正确。残帧、背景色泄漏、滚动后命中错位、Sticky Prompt 遮挡与收尾未刷新，都需要在连续帧和实际输入序列中检查。

建议分层：纯函数 → 真实 Pi 组件 → Golden 布局 → 终端画面与交互 → 真实终端人工验收。第一阶段复用现有夹具和 tmux；确认覆盖缺口后，再评估 [xterm.js 的 headless 模式](https://github.com/xtermjs/xterm.js) 和 [node-pty](https://github.com/microsoft/node-pty)，不默认引入新依赖。

| 场景 | 验收内容 |
|---|---|
| 长回复 Streaming | 无明显闪屏，最终内容完整 |
| 连续 30 个工具 | 分组、滚动与回合收尾正确 |
| Compact → On → Off | 无历史消息丢失或残留摘要 |
| `/reload` 与恢复会话 | 不重复安装，无旧组件误操作 |
| 100 → 60 → 120 列 | 换行、Hover、点击与滚动锚点正确 |
| 大型 Diff | 超限降级、展开、按需计算与取消 |
| 长输出 Show More | 完整预览打开，外层卡片不被收起 |
| 历史 Session Resume | 工具和 Thinking 正确恢复 |
| 多回合 Rewind | 文件和对话状态一致，未追踪变化有提示 |
| 反复开关 Ctrl+O | 无选区、展开状态、计时器残留 |

### 8.2 补齐性能门禁

现有 [热路径基准](../scripts/benchmark-hot-paths.ts) 及 [基线](../scripts/bench-baseline.json) 已包含同机校准和噪声容差。继续保留，不用单次测量直接重写基线。

| 基准 | 当前情况 | 后续工作 |
|---|---|---|
| 会话用量增量统计、Bash 尾预览 | 已有 | 保留，补整条 Footer 初始化与刷新 |
| 普通流式回复 | 已有 | 新增 2/5/10/16/40ms 输入速率 |
| 展开态 Edit Diff | 已有 | 补极端覆盖 Write、折叠、Hover 和 Resize |
| Ctrl+O 50k 行滚动 | 修复前 P95 3.289ms（合成 5 行项）；现 0.007ms，滚动帧子组件 render 0 次 | 新增组件调用次数及 P50/P95 |
| Compact 大会话 | 不充分 | 测量工具结束、重放和模式切换 |
| Shadow Git 超过保留上限 | 未进入门禁 | 比较第 50 回合前后，统计 GC 次数 |
| 状态栏冷启动 | 未进入门禁 | 统计 Git 子进程数量和首次显示延迟 |

优先使用稳定的结构性断言：例如内容未变时 Hover 新增 Myers 调用必须为 0，比要求任何 CI 机器都在 2ms 内完成更可靠。时间指标同时记录 P50、P95、最长同步阻塞和重复运行波动。先报告，再把稳定指标升级为阻断项。

### 8.3 内存与生命周期专项测试

检查 Shiki、Thinking、工具绘制、Write 元数据、Agent 标题、快照 Store、Compact 组件集合与 Git/PR 缓存。不根据静态分析直接判定内存泄漏。

建议压测流程：初始化 → 500 个工具调用 → 100 个 Thinking 文档 → 30 次模式切换 → 会话切换和恢复 → 释放会话 → 重复多轮，记录堆内存、存活组件、缓存条目、定时器和订阅数量。

验收关注是否持续线性增长、已退出会话是否仍被引用、无订阅时定时器是否停止，而不是要求全部内存在退出会话后立即回到进程启动值。

<a id="maintenance"></a>

## 九、代码精简与模块边界

以下文件规模来自调研基线。行数只用于定位阅读和维护成本，不是必须拆分的依据。

| 文件 | 行数 | 建议边界 |
|---|---:|---|
| [compact-thinking.ts](../extensions/feature/compact-thinking.ts) | 2,157 | 文档与布局缓存、运行时生命周期 |
| [compact-mode.ts](../extensions/renderer/compact-mode.ts) | 1,832 | 回合状态、组件索引、挂载与重放 |
| [panel.ts](../extensions/config/panel.ts) | 1,767 | 可见设置、已隐藏设置的 UI 构建逻辑 |
| [mouse/interaction.ts](../extensions/renderer/mouse/interaction.ts) | 1,363 | 命中定位、动作处理、安装与释放 |
| [working-message.ts](../extensions/feature/shell/working-message.ts) | 1,100 | 统计与动画驱动 |
| [context.ts](../extensions/feature/context.ts) | 1,086 | 保留完整功能，必要时隔离计算与展示 |
| [grouping.ts](../extensions/renderer/tool/grouping.ts) | 1,079 | 分组规则与视觉布局，稳定行为后再拆 |
| [ccstyle-tool.ts](../extensions/renderer/tool/ccstyle-tool.ts) | 914 | 通用呈现与特殊工具适配 |

静态依赖图中，从生产入口没有找到到达 [thinking-summary-stream.ts](../extensions/feature/thinking-summary-stream.ts) 和 [pi-type-compat.ts](../extensions/utils/pi-type-compat.ts) 的路径。前者仍有独立测试，后者属于历史类型兼容逻辑。先确认动态引用、外部消费和最低版本承诺，不直接删除。

<a id="releases"></a>

## 十、建议版本规划

以下为单人开发并含测试的粗略估算，不含等待跨平台设备、评审和发布的时间。若跨分支恢复或索引迁移需要改变数据格式，应单独评估工期。

### 2.0.0-rc.2：交互与恢复正确性（约 4–7 个开发日）

- [x] 公开 Renderer 下 Show More 的失败用例和最小修复。
- [x] 公开 Renderer 测试夹具与 11 份差异评审。
- [x] 当前分支上的多回合恢复计划及确认流程。
- [x] 全部跳过、部分失败、冲突与导航取消处理。
- [x] 多实例索引隔离和并发回归测试。
- [x] 损坏配置提示与 Pi 1.10 补丁诊断。

验收：生产路径纳入测试；支持的恢复场景中代码与对话结果明确一致；不新增普通用户的配置负担。

### 2.0.0-rc.3：降低可感知卡顿（约 3–5 个开发日）

- [x] Write Diff 单次计算、预算与超限展示。
- [x] Hover、Resize 不重新执行 Myers。
- [x] 快照维护从编辑工具等待链路移出。
- [x] 高频流式调度改进。
- [x] 状态栏 Git 启动采集去重。
- [x] 增加对应性能基准和结构性断言。

### 2.0.0 正式版：稳定性收口

- [ ] 中英文 README、配置文档、示例和实际行为一致。
- [ ] 使用确认过的 Renderer 路径更新渲染示例，逐份审核差异。
- [ ] 明确最低支持版本、开发锁定版本和已验证版本。
- [ ] 审核上游增量修复，必要时更新 `VENDOR.md`。
- [ ] Linux、macOS、Windows 的关键场景验证，记录未覆盖项。
- [ ] 真实终端验收鼠标、滚动、缩放和会话恢复。
- [ ] 检查 `npm pack --dry-run` 的打包清单。

不在正式版前增加其他大型新功能。发版流程另见 [release.md](./release.md)。

### 2.1.0：长会话与架构优化（约 5–10 个开发日）

- [x] Ctrl+O 浏览层按视口渲染与整屏缓存（未引入独立高度索引，理由见 B4 实施结果）。
- [ ] Compact 大会话基准，按结果决定是否维护工具索引。
- [ ] 明确回合状态转换和 Runtime 释放规则。
- [ ] 长时间运行、内存与多运行时隔离测试。
- [ ] 依据公开路径验证结果评估减少 Legacy 依赖。

### 2.2.0 及以后：精简和长期维护

- [ ] 清理经过验证且不再需要的兼容代码。
- [ ] 收敛配置面板内部实现和文档生成规则。
- [ ] 跟踪 Pi 公开能力，逐步减少私有补丁。
- [ ] 完善主题可访问性及慢终端体验。
- [ ] 按上游能力重新评估 Markdown 稳定前缀与尾部增量渲染。

<a id="acceptance"></a>

## 十一、验收指标

以下是建议目标，不是已经取得的优化结果。所有耗时对比应固定宿主、依赖、输入、列宽、预热方式和统计口径。

| 指标 | 当前基线 | 建议目标 |
|---|---|---|
| 自动化测试 | 1020 通过，1 跳过 | 持续零失败，跳过项有平台说明 |
| 生产 Renderer Golden | 36/36 逐字一致，差异 0 | 每份差异有明确预期及验证 |
| 长输出点击 | 公开路径预览调用 0 次，点击后收起 | 预览调用 1 次，保持展开 |
| 极端覆盖写折叠 | 修复前约 610–622ms；现 15.1ms（1,500 行 100%） | <30ms，允许明确降级 |
| 极端写入后的 Hover | 修复前约 612–634ms；现新增 Myers 调用 0 次 | <2ms，新增 Myers 调用为 0 |
| 高频流式更新 | 修复前 200 次输入产生 168 次下游更新；现 11 次 | 默认配置下约 10–25 次，最终帧立即提交 |
| 50k 行浏览滚动 P95 | 7.36ms，合成场景 | <2ms，工作量受视口限制 |
| 超过快照保留上限后 P95 | 修复前 104.25ms；现 17.81ms（本机 65 回合） | <25ms，前台无完整 GC |
| Full Git 启动采集 | 修复前 6 个子进程；现 3 个 | 3 个或更少 |
| 回滚一致性 | 已复现区间遗漏与跳过后导航 | 支持的场景正确；不完整时明确提示和确认 |
| 配置与文档 | 存在漂移 | 默认值、枚举与面板可见性自动校验 |
| 新增运行时依赖 | — | 前两个阶段尽量为 0 |

通用验证命令：

```bash
npm run ci
npm run test:golden
npm run bench:check
npm run coverage
```

涉及渲染时另做真实 TUI 验证。涉及持久化时使用临时项目与隔离的 `PI_CODING_AGENT_DIR`。未评审前不更新 Golden 或性能基线，不把重新生成的预期输出当作验证证据。

<a id="non-goals"></a>

## 十二、暂不做的事情

1. 不改用 React、Ink 或其他 TUI 框架。保留 Pi 原生组件与扩展机制。
2. 不一次性删除所有原型补丁。先验证公开 API 的覆盖范围和回退条件。
3. 不为解决快照索引问题直接引入 SQLite 或全局状态管理框架。
4. 不重写 Markdown 渲染器。先解决调度和重复计算。
5. 不把所有配置重新放回面板，不将算法调优转嫁给用户。
6. 不为减少行数盲目拆文件，也不删除仅凭静态图判断不可达的模块。
7. 不整包同步上游功能。保护 fork 的已有行为和已完成的精简。
8. 不在当前版本未复现时盲改 Compact 残帧逻辑。

<a id="execution"></a>

## 十三、执行顺序

| 顺序 | 工作项 | 第一条验证 |
|---:|---|---|
| 01 | 修复公开 Renderer 的 Show More 点击（已完成） | 25 行 Bash 输出，单击末行后预览打开且卡片保持展开 |
| 02 | 建立生产路径测试（已完成） | 两条路径运行同一批夹具，逐份审核 11 份差异 |
| 03 | `/rewind` 多回合恢复（已完成） | 第一轮改 `a`、第二轮改 `b`，回到第一轮之前两者均恢复 |
| 04 | 快照隔离与不完整恢复（已完成） | 两个 Store 写入均可读；全部跳过时不自动导航 |
| 05 | 限制大文件 Diff 阻塞（已完成） | 1,500 行全量覆盖：首次折叠 421.1ms → 15.1ms，Hover/Resize 新增 Myers 0 次 |
| 06 | Shadow Git 后台维护（已完成） | 连续 65 回合：第 51–65 回合 P50 12.36ms / P95 17.81ms，GC 在收尾 flush 中 68.24ms |
| 07 | 高频流式调度（已完成） | 5ms 间隔、1 秒合成流：200 次输入 → 11 次下游更新（原 168），末帧直通 |
| 08 | 状态栏启动去重（已完成） | full 6→3、branch 2→1、off 3；footer 首屏不再等 git |
| 09 | 诊断与配置一致性（已完成） | diag 显示 `installed (prepareFrame)`；损坏配置警告只提示一次（原为永不提示） |
| 10 | 2.0 正式版验收（已完成） | CI 1090 测试 / 1089 通过 / 1 跳过；Golden 37；性能门禁 ok；真实终端见下方验收记录 |
| 11 | Ctrl+O 浏览层优化（已完成） | 50k 行纯滚动 P95 3.289→0.007ms；真实终端 Ctrl+O 打开、(100%)→(91%)、esc 退出 |
| 12 | Compact 索引与状态机 | 大会话重放和工具结束前后对照，确认实际收益 |
| 13 | Runtime 生命周期（RSS + heap snapshot 已补，未修复） | `/reload`×20 RSS：核心 +19.3MB、仅本扩展 +70.6~90MB；快照每次遗留约 346 个 `Module`（jiti 闭包 173/次），保留链为模块图自环、未定位外部持有者；量级随 agent dir 变化（临时 dir 0.35–1.25MB/次） |
| 14 | 历史兼容代码精简 | 最低支持版本和公开路径覆盖确认后再移除 |

**首个可独立交付的改动建议为 A1。** 先让公开路径的点击测试稳定失败，再修复视图识别，复验旧路径和真实终端。只处理这一条交互链，不同时重写组件、更新整批快照或删除旧 Renderer。

### 2.0 验收记录（本次）

| 项目 | 证据 |
|---|---|
| CI | `npm run ci`：1090 测试 / 1089 通过 / 1 跳过 / 0 失败；biome 261 文件、`tsc --noEmit` 通过 |
| Golden | `npm run test:golden`：37 通过；`tests/public-render-golden.test.ts` 断言两条路径输出逐字一致 |
| 性能 | `npm run bench:check`：`perf gate ok (tolerance 1.8x, noise floor 0.3ms)` |
| 真实终端 · 诊断 | pi 1.10.0 / 120×46：`/ccstyle diag` → `main screen: installed (prepareFrame)`、`no compat issues reported this session` |
| 真实终端 · 损坏配置 | 临时写入非法 JSON：启动提示 `Warning: pi-cc-extensions.json 无法解析，已用默认配置…`，mode 回退 `on`；退出后 sha256 比对确认原文件已原样还原（`e4b20c4e…`） |
| 真实终端 · footer | 同次启动首屏即显示 `main +1714 -284`，git 段未阻塞光标区 |
| 打包 | `npm pack --dry-run`：143 文件 / 650.9 kB；顶层 extensions 127、themes 6、assets 4、docs/CONFIG.md、两份 README、CHANGELOG、LICENSE、package.json，无 tests/scripts 泄漏 |

未覆盖：Windows / macOS 真机、超大工作区 git 采集耗时。`/reload`×20 已补 RSS + heap snapshot 证据（核心 +19.3MB、仅本扩展 +70.6~90MB，每次遗留约 346 个 `Module`，见 6.1 实施结果），但保留链为模块图自环，未定位外部持有者、未修复。
