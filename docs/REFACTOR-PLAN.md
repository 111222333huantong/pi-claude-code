# 2.0 重构计划（P0–P4）

冻结基线 `1af9cbc`（2.0.0-rc.1 + 优化 01–11）。执行期间不发 rc，完成后进 2.0.0。

## 目标

1. 修 `/reload` 内存泄漏（执行顺序 13）：用所有权释放替代追持有者。
2. 删除 legacy 渲染路径（执行顺序 14）。
3. 拆分 1,837 行的 `compact-mode.ts`：状态层与视图层分离。
4. 不改 UI 表现；每阶段有回滚点与外部证据。

## 非目标

不改面板布局、diff/markdown/shiki、rewind 数据模型；不引入状态框架；不做性能优化。

## 现状

- `extensions/` 126 文件 / 38,639 行；`tests/` 114 文件 / 33,113 行。
- `Symbol.for` 槽位 39 个；模块级 `let` 145 处；`pi.on` 86 处；`setInterval` 10 / `setTimeout` 24；`registerCommand` 8。
- `pi.on()` 返回退订函数（`types.d.ts:1252-1278`），86 处全部丢弃。
- `session_shutdown` 的 reason 含 `reload`（`types.d.ts:676-679`），仅 14 个文件注册。
- `PatchRegistry` 已有 install/dispose/owns/ensure 语义。

## P0 测试安全网（1 天）

新增 `tests/compact-round-state.test.ts`：显式状态机矩阵。判据：CI 全绿、行为零变化。回滚：纯新增。

## 执行顺序（2026-xx 修订）

实测 `/reload` 泄漏已由两项根因修复压到本扩展侧 0.146 MB/次（真实配置剩余 1.8–2.1 MB/次归属外部包 `pi-freeflow`、`model-menu.js`），P1 的泄漏目标已达成，整层迁移推迟到 2.1.0。实际顺序改为：

1 ~~P0 测试安全网~~（完成）
2 内存泄漏定位与修复（执行顺序 13，完成）
3 ~~P2 单一路径~~（完成，`59a9a60`）
4 P3 状态层收敛（进行中）
5 P4 验收

## P1 Runtime 所有权层（推迟到 2.1.0，3–5 天）

新增 `extensions/runtime/owner.ts`。86 处 `pi.on` 保存退订函数；34 处定时器登记；`session_shutdown(reason=reload)` 整批释放。判据：`/reload`×20 增量 ≤ 1.5MB/次；patch chain 不增长。回滚：逐 feature 迁移。

Gate：先验证 `/reload` 是否真的以 `reason: "reload"` 触发 `session_shutdown`；否则方案重做。

### 实施进度（2026-12-19）

- Gate 通过：`SessionShutdownEvent.reason` 联合类型含 `reload`；`AgentSessionRuntime.teardownCurrent` 对 new / resume / fork / quit / reload 都发 `session_shutdown`。
- 新增 `extensions/runtime/owner.ts`：`SessionScope`（timer / interval / onDispose，dispose 后新调度为 no-op）+ `RuntimeOwner`（收集 `pi.on` 退订；`factory()` 工厂级资源域；`beginSession` / `endSession(reason)`；reload / quit 整层释放）。8 个单测。
- `extensions/index.ts` 最先安装 owner，并注册 `session_start` / `session_shutdown` 两个 handler。
- 首片迁移：`esc-steer`、`double-esc-clear` 的裸 `setTimeout` / `clearTimeout` 全部换成 `SessionScope.timer`；`session_start` 重置 scope，`session_shutdown` dispose。两文件已无裸 timer 调用。
- 第二片迁移：`working-message` 的 5 处裸 timer 收口——心跳（1s）与 stall watchdog（250ms）进 `factory()` 域（跨会话保留、reload 释放）；completion / thought 状态 / 同帧刷新进会话 scope。文件内仅剩 Loader 原型对宿主 `intervalId` 的 `clearTimeout`。
- 第三片迁移：`footer` 的组件级 3 处 timer 收口——git 轮询链、usage 轮询、MCP 轮询进组件私有 `SessionScope`，`dispose()` 一次释放，替代 3 个裸 `clearTimeout` / `clearInterval`。
- 第四片迁移：`statusline` 的 run 计时 ticker 与配置 watch debounce 进 `factory()` 域，显式 stop 改为 handle.clear()；文件监听自身 `unref` 保留。
- 真实 TUI 验证（2026-12-19）：有字草稿双 Esc 清空、esc-steer 中断后续发排队消息、`!` bash 模式 Esc 取消、空闲 Esc 均正常。
- 计数：`pi.on` 89（含 owner 2 个）；裸 timer 35 → 22（`esc-steer` / `double-esc-clear` −4，`working-message` −5，`footer` −3，`statusline` −2，owner 内部 +1）。
- 剩余：snapshot-git、compact-thinking、renderer、spinner-ticker 等约 16 个文件；`pi.on` 退订迁移待逐 feature 接入 `RuntimeOwner.on`。

## P2 单一路径（完成，`59a9a60`）

硬删除而非开关翻转：`isPublicToolRendererTool()`、3 个环境开关、`publicPath` 分支、`installGlobalToolRendering` 原型补丁全部移除；渲染只走公开 `registerToolRenderer` 解析器。`renderShell: "self"` 恒成立，展开卡片用 `Box(1,0)` + `Spacer(1)` 在 `ccstyle-tool.ts` 内补背景，标题行自己补同色满宽。`installDefaultMode` 只剩所有权 token + shutdown 清动画；唯一保留的原型补丁是 `installToolExpandedBackground`（非 self 工具）。测试统一经 `tests/helpers/public-tool.ts` 的 `publicToolDefinition()` 构造生产等价组件。

判据：`grep` 旧符号为空；CI 1058 / 1057 pass / 1 skip；golden 37 无差异；`bench:check` 通过。

## P3 状态层收敛（完成，`3426628` → `2f26488`）

`compact-mode.ts` 1,837 行拆为 6 个文件，均 < 700 行：

| 文件 | 行数 | 职责 |
|---|---:|---|
| `compact-mode.ts` | 571 | 补丁装配、事件分发 |
| `compact-state.ts` | 224 | 模块级组件跟踪、尾行索引、hover/展开入口 |
| `compact-round-state.ts` | 94 | 纯回合查询与时间戳判定 |
| `compact-round-engine.ts` | 652 | 回合生命周期、静默期、收尾 |
| `compact-round-tail.ts` | 284 | 尾行挂载/归位/摘除、跨 refresh 过户 |
| `compact-round-view.ts` | 391 | live 槽位与展开面板视图 |

判据：P0 矩阵全绿；`bench:compact` 0.020/0.058、0.144/0.212、0.631/1.061ms（±20% 内）；golden 37 无差异；CI 1057 pass / 1 skip。

## P4 验收（完成，`936cb9a`）

- CI：1058 / 1057 pass / 1 skip；golden 37 无差异；`bench:check` 通过；`npm pack --dry-run` 149 文件 / 653.1 kB。
- 版本升 `2.0.0`，CHANGELOG 增加重构条目，`npm run docs:tool-render` 重生成示例（修复 codemode/ask_user 展开缺卡片背景，文档 diff 仅版本号）。
- 真实 TUI（DeepSeek V3，11× `/reload`）：`/ccstyle` 7 tab / 9 Essentials、Style tab 正常、`/rewind` 空历史提示、`!echo hi` bash 输出、`Ctrl+O` 详细 transcript 均正常；配置 sha256 与备份一致。
- `/reload` 泄漏复测 3 起点斜率 2.34 MB/次，与此前真实配置归因（`pi-freeflow` 主导）一致，本扩展侧无残留项。
- 未 push / 未发布，等明确批准。

## 止损

P1 三天内 RSS 未降到 ≤1.5MB/次则暂停，重新评估是否转上游 issue。
