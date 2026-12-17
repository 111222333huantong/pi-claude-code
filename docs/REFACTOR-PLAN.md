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

## P2 单一路径（完成，`59a9a60`）

硬删除而非开关翻转：`isPublicToolRendererTool()`、3 个环境开关、`publicPath` 分支、`installGlobalToolRendering` 原型补丁全部移除；渲染只走公开 `registerToolRenderer` 解析器。`renderShell: "self"` 恒成立，展开卡片用 `Box(1,0)` + `Spacer(1)` 在 `ccstyle-tool.ts` 内补背景，标题行自己补同色满宽。`installDefaultMode` 只剩所有权 token + shutdown 清动画；唯一保留的原型补丁是 `installToolExpandedBackground`（非 self 工具）。测试统一经 `tests/helpers/public-tool.ts` 的 `publicToolDefinition()` 构造生产等价组件。

判据：`grep` 旧符号为空；CI 1058 / 1057 pass / 1 skip；golden 37 无差异；`bench:check` 通过。

## P3 状态层收敛（3–4 天）

`compact-mode.ts` 拆 `compact-round-store.ts` + `compact-lifecycle.ts`；模块级状态按 session/round 归位。判据：拆分后每个文件 < 700 行（原 600 行按 1837 行总量调整）；P0 矩阵全绿；`bench:compact` ±20%；golden 无差异。

## P4 验收（2 天）

CI、golden、bench:check、pack；真实 TUI 全场景；升 2.0.0；发布等批准。

## 止损

P1 三天内 RSS 未降到 ≤1.5MB/次则暂停，重新评估是否转上游 issue。
