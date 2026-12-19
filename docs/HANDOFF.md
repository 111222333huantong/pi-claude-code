# pi-claude-code 2.0 交接文档

> 生成：2026-12-12，最近更新：2026-12-19（合 upstream `41431d8` v1.0.26–v1.0.27；README 首屏、GitHub Release 补齐；新增上游漂移巡检与 Windows 测试子集）。对话过长，切窗口前先读这份 + `git log --oneline -6`。
> 仓库：`/home/wjr/pi-fork/pi-cc-extensions`（Pi cwd 同此）。
> 包/仓库：`pi-claude-code`，`git@github.com:111222333huantong/pi-claude-code.git`。

## 0. 30 秒现状

- 版本 `2.0.0`（tag `v2.0.0`，npm latest 2.0.0）。本地 `main` 到 `754fe54`（merge upstream `41431d8`，v1.0.26–v1.0.27），未 push；P2 单渲染路径（`59a9a60`）、P3 compact 拆分（`3426628` → `2f26488`）、P4 验收（`936cb9a`）均已完成。
- 工作区：P0 文档 + 上游漂移巡检 + Windows 子集已提交 `72646a7`；P1 Runtime owner 层（`extensions/runtime/owner.ts` + 首片迁移）待提交。两个新 workflow（`upstream-drift.yml`、`ci.yml` 的 windows job）要 push 后才会真正跑。
- 最近全量 CI：1078 tests / 1077 pass / 1 skip / 0 fail；golden 37/37；`bench:check` 通过；`npm pack` 149 文件 / ~655 kB。
- 当前用户配置：`mode=on`，`~/.pi/agent/pi-cc-extensions.json` sha256 `e4b20c4e6321fff7b2f1373e79eaef4a16a1acd94c3e16be17fd9a8c7edef87d`。
- 已完成：`docs/OPTIMIZATION-PLAN.md` 执行顺序 01–11（A1–A5、B1–B5、C1–C3）+ 第 10 项 2.0 验收；`docs/REFACTOR-PLAN.md` 的 P0、P2、P3、P4；P1 Runtime 所有权层 2.1.0 已开工（owner + 首片迁移）。
- C4 已测量并决定不改：扫描是事件驱动、非每帧，9,002 节点全树 0.605/0.927ms（`npm run bench:compact`）。
- 执行顺序 13 已定位并修完本扩展侧：`/reload` 增长 3.5 MB/次 → 0.146（`-ne` 仅本扩展）/ 0.171（干净 agent dir，无 `-ne`）。两处根因：`loaded-stats` 用 `DefaultResourceLoader` 默认值会 jiti 加载全部扩展模块（改 `noExtensions: true` + `packageManager.resolve()`）；`compact-thinking` 的 `updateContent` 包装器在 shutdown 时被外层包装挡住（`unwrapCompactThinkingPrototype()`）。
- 未做：执行顺序 12 的常驻索引部分（C4 已测量并决定不建）、P1 Runtime owner 层剩余迁移（首片已完成）；执行顺序 14 已由 P2 完成。
- 下一步：P1 Runtime owner 层剩余迁移（statusline / footer / working-message / compact-thinking / renderer，逐 feature 接 `RuntimeOwner.on`）；P0 分发（piindex.dev 收录 issue + 3 个 awesome-pi 列表 PR）待批准。

## 1. 用户偏好与授权

- 中文；结论先行；短句；无 emoji；少过程旁白。
- 非平凡改动前一句话说明：改哪些文件、可写范围、完成判据、第一条真实验证。
- 偏好前后对比，不要散乱 work-item 清单。
- 一次一个可回滚步骤；每步给 `npm run ci` / golden / TUI 外部证据。
- 用户会追加多测测；TUI 实测优先于单测结论。
- 本地 commit 可以做；push、npm publish、GitHub Release 必须用户明确批准。
- 不删 `/context`；不盲修未复现的 B2；不顺手重构。
- 测试启动 pi 优先 `--model opencode-cli/opencode/deepseek-v4.1-flash-free --thinking high`；`--no-extensions` 时该模型 id 不可用。

## 2. 硬事实

### git

```
8164106 feat: add /rewind conversation rollback          (local)
843fe2a fix: harden git probes, correct sub marker, ...  (local)
44a8a15 feat: public tool renderers by default, ...      (pushed)
1b5489d merge: upstream v1.0.25 — frozen TUI teardown fix
```

工作区：`M package.json`（fullscreen/mouse/editor/rewind/checkpoints）。

### 版本 / 发布

- npm：2.0.0（2026-12-17）；last-day 261 / last-week 515 / last-month 1,536。
- pi-package-index：`categories` 对全部包为空（索引未填充），不是本包问题；30 天下载 pi-open-tui 29.7K、上游 14.3K、本包 1.3–1.5K。
- GitHub：1 star，0 release（此前 `gh release list` 误查了 upstream）；2026-12-19 已建 v1.8.0 与 v2.0.0。v1.9.0 缺 tag 且提交未 push，暂缺。
- 上游 minuque/pi-cc-extensions：166 stars，v1.0.26；#115 git 泄漏（本地已加固）、#114 footer sub（已修）、#108 compact 残帧（未复现）。

### 环境

- Pi 1.10.0：`/home/wjr/.pi/agent/install/releases/1.10.0/node_modules/@earendil-works/pi-coding-agent`
- 可执行：`/home/wjr/.pi/agent/bin/pi`
- 主配置：`~/.pi/agent/pi-cc-extensions.json`
- 状态栏：`~/.pi/agent/statusline.json`
- 会话：`~/.pi/agent/sessions/--home-wjr-pi-fork-pi-cc-extensions--/*.jsonl`
- Wayland；wl-paste/wl-copy 有；xclip/xsel 无。
- tmux socket：`ccpub`（功能）/ `lag`（性能），120x46 fullscreen。

### 门禁

- `npm run ci` = biome + tsc + node --test；当前 1078 tests / 1077 pass / 1 skip。
- golden 37/37；`bench:check` 通过（1.8x 容差）。
- 2.0.0 已删 legacy 原型补丁路径，渲染测试统一走公开 `registerToolRenderer`；`tests/public-render-golden.test.ts` 与 `tests/public-renderer-matrix.test.ts` 覆盖宽度/展开/mode。
- `npm run drift:check`：按 `PATCH_BETS.source` 抓 npm 最新 pi tag 的 7 个上游文件，sha256 对比 `scripts/upstream-drift-baseline.json`；3 条伪 source（transcript-gutter / editor-factory / write-ownership）列为 MANUAL。`.github/workflows/upstream-drift.yml` 每周一 03:23 UTC 跑，漂移退出码 1。
- `npm run test:windows`：39 个纯逻辑测试文件（344 例）跑 `windows-latest`，名单在 `tests/windows-subset.json`；git / 剪贴板 / tmux / 符号链接类用例仍只在 Linux 跑。CI job 名 `windows`，与 `test` / `peer-latest` / `perf` 并列。

## 3. 已完成

### 3.1 P0 公共渲染器（44a8a15）

- `default-mode.ts` 注册 `pi.registerToolRenderer`；`resolveCcstyleToolRenderers`。
- 默认公共路径；逃生阀 `CCSTYLE_LEGACY_TOOL_RENDERER=1`。
- 展开卡底色用 `withExpandedCardBackground` 恢复。
- 尾巴未做：原型补丁删除被约 100 个渲染测试 + 7 个 golden diff 挡住。
- 已知 7 diff：tool-group/expanded-120、compact expanded/running 等；pilot 已回滚。

### 3.2 Phase 2 精简（44a8a15）

| 删除 | 替代 |
|---|---|
| table-copy | 原生复制 |
| 路径 OSC8 | pi `terminal.hyperlinks` |
| mermaid 方言增强 | pi 1.9 `lovely-mermaid`（丢圈数字转换） |
| pi-paster 535 行 | 自研 190 行 Linux paster |
| scrollStepLines 死键 | pi `fullscreenWheelScrollLines` |

净减：生产 2.0k LOC、测试 3.0k LOC、2 个依赖。

### 3.3 粘贴

- `[Image N]` 保留在发送文本；提交时挂 image 附件。
- Wayland `wl-paste` / X11 `xclip`；PNG/JPEG/WebP/GIF；10MB 上限。
- `onTerminalInput` 消费 Ctrl+V，避免 pi 内建快捷键冲突。
- 开关 `enableImagePaster` 默认 true；Windows/macOS 走 pi 原生。
- 测试 20（8+12）。

### 3.4 输入性能（44a8a15）

- 根因：pi 1.6+ 内容变化丢整树 renderCache；插件每帧重跑 `truncateToWidth`。
- 修复：`renderer/tool/result.ts` LineRenderCache（按宽度 slot、数组身份+签名、LRU 4）。
- 实测：400 键 CPU 1811ms → 298ms（6.1x）；truncate 1245ms → 91ms；单键 4.5ms → 0.75ms（原生 0.34ms）。
- 纯滚动已由 pi #11968 修好，插件约等于原生。
- 未缓存 user-message/startup/statusline（收益小风险高）。

### 3.5 稳定修复（843fe2a）

- B1：`utils/git-exec.ts`，SIGKILL、GIT_OPTIONAL_LOCKS=0、GIT_TERMINAL_PROMPT=0、windowsHide、16MB、utf8；footer+statusline 接入。
- B3：footer `sub` 改 `isUsingOAuth(model)`；API-key OpenAI/xAI 不再误标。
- B4：`withStickyMarkers` 复制数组，遵守 pi 1.6+ 只读契约。
- B5：删 `scrollStepLines`；Essentials 11→10。
- 新测试 6（3+3）。

### 3.6 A1 `/rewind`（8164106）

- `feature/rewind/points.ts`：20 条、预览 80 字、`targetId=parentId`、跳过 root/空、支持 blocks+图片标记。
- `feature/rewind/index.ts`：`/rewind`、select、isIdle、waitForIdle、navigateTree(summarize:false)、setEditorText、图片警告、错误通知。
- 接线 `extensions/index.ts` 的 `registerRewind(pi)`。
- 测试 12。
- TUI：两轮 → 菜单新→旧 → 选旧 → 对话清空、ctx 5.1k→2.7k、编辑器预填。
- 边界：只回滚对话；图片不恢复；busy 拒绝。

### 3.7 E3 / D3

- E3 keywords 已加（未提交）。
- D3 启动互操作提示 1.8.0 已有：外部 patch、write 归属、compat 漂移三条 notice。
- D3 其余（below-editor、subagent stderr）留 2.1。

### 3.8 优化计划 01–11（2.0.0-rc.2 范围）

全部细节见 [`docs/OPTIMIZATION-PLAN.md`](./OPTIMIZATION-PLAN.md) 各项的“实施结果”。

| 项 | 结果 |
|---|---|
| A1 公开路径 Show More | `resolveToolIoView()` 优先 `resultRendererComponent` |
| A2 `/rewind` 跨回合 | 区间快照、first-touch 基线、备份、冲突分类 |
| A3 不完整回滚 | `ctx.ui.confirm` + `isIdle` + 叶子重查 + 仅 `complete` 导航 |
| A4 多实例覆盖 | `state.lock` 项目级文件锁，30s 陈旧回收；`loadState` 每次读盘 |
| A5 两路径一致 | 36/36 逐字一致，4 处真缺陷 + 7 处夹具缺口 |
| B1 覆盖写 Diff | 一次 Myers 同时出行与计数；1,500 行 421.1ms → 15.1ms |
| B2 影子 Git 维护 | ref 删除走单次事务；reflog/gc 后台去抖；P95 104.25 → 17.81ms |
| B3 流式调度 | catch-up 改 40ms 间隔 + 滞回；200 帧 168 → 11 次下游更新 |
| B4 Ctrl+O 浏览层 | 签名缓存 + 视口切片；50k 行 P95 3.289 → 0.007ms |
| B5 启动 Git | 删前置采集；full 6→3、branch 2→1 |
| C1 主屏诊断 | 按实际挂点报告 `installed (prepareFrame)` |
| C2 损坏配置警告 | TDZ 根因；声明前移 |
| C3 文档漂移 | `signs`→`classic`、Essentials 10→9、样例重生成 |

新增基准脚本：`bench:hot`、`bench:stream`、`bench:browse`、`bench:write-diff`、`scripts/benchmark-snapshot-capture.ts`、`scripts/compare-renderer-paths.ts`。

## 4. 关键决策

1. 包名不变；定位 fullscreen + checkpoints。
2. 公共 renderer 默认 + 旧路径逃生阀；测试暂留旧路径。
3. 原型补丁删除与默认切换分开。
4. 删低价值功能但不破坏老配置；`enableImagePaster` 保留。
5. `/context` 原样保留（用户否决）。
6. A1 进 1.9.0；A2 是 2.0 卖点。
7. B2 不盲修。
8. 只做局部行缓存。
9. git 探针共享 helper；SIGKILL 为 Windows 必要。
10. 本地 commit 可做；push/publish 需批准。

## 5. 路线图

| 阶段 | 版本 | 内容 | 验收 |
|---|---|---|---|
| 1 | 1.9.0 | 版本+CHANGELOG+README /rewind+E3 | ci 绿、golden 37、pack 干净 |
| 2 | 2.0.0-rc | A2 + C1 | 新测试、TUI 回滚实测、ci 绿 |
| 3 | 2.0.0 | release/tag、分类、README 首屏、双周节奏 | 发布 + 指标 |

指标：30 天 ≥2.5k/月（rank ~750）；90 天 ≥3.4k/月（Top 500）。

## 6. 先做：1.9.0 收口

1. 版本 1.8.0 → 1.9.0：`package.json` + `package-lock.json` 两处（顶部、`packages` 的 `""`）。
2. CHANGELOG：`## [Unreleased]` 改为 `## [1.9.0] — 2026-12-12`，上方新增空 `## [Unreleased]`。
3. README.md / README.en.md 功能表加 `/rewind` 行；小工具段补一句。
4. `npm run ci`；`npm run test:golden`；`npm pack --dry-run`。
5. 本地 commit，建议信息 `release: 1.9.0`，包含 keywords。
- 不要用 `npm version`（preversion 会跑全量脚本）。

## 7. 核心：A2 shadow-git（2.0.0-rc）

### 7.1 目标

- `/rewind` 四项：代码+对话 / 仅对话 / 仅代码 / 从此重新总结。
- 检查点独立于项目 .git：不改 HEAD、不改 index、不 stash。
- 只跟踪 edit/write；bash 写文件不跟踪（文档写明）。
- 非 git 目录可用；单文件 8MB 上限；快照上限 50。

### 7.2 目录

```
~/.pi/agent/rewind/<project-hash>/
  git/            # GIT_DIR
  snapshots.json  # entryId ↔ commit、时间、路径
```

hash：cwd sha1 前 16 位。

### 7.3 git 约定

- 每次显式：`GIT_DIR=<shadow>/git`、`GIT_WORK_TREE=<cwd>`、`GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`。
- 复用 git-exec 的超时/SIGKILL 思路；新建 `snapshot-git.ts`，不复用探针 helper 语义。
- init 后断言 `git rev-parse --git-dir` 等于 shadow 路径。
- commit：先列 >8MB/二进制跳过，再 `git add -- <paths>`；默认尊重 .gitignore。
- restore：`git diff --name-only <commit>` 取路径；`git checkout <commit> -- <paths>`；checkpoint 中不存在的新增文件，只删本回合工具触碰过的路径，禁止全局 `git clean`。

### 7.4 捕获时机

- 推荐：每回合首次 edit/write 前建 baseline；此后每次 edit/write 后 commit（可选）。
- 简化：before_agent_start 建一次快照，回滚恢复该快照与当前差异。
- 与 /undo 的单文件写前快照区分。

### 7.5 菜单语义

1. 代码+对话：先 restore 代码，成功后再 navigateTree；失败不动对话。
2. 仅对话：A1 现状。
3. 仅代码：只 restore。
4. 从此重新总结：navigateTree(target,{summarize:true})，需确认（有 LLM 调用）。
- 无快照：对应项禁用或提示。

### 7.6 安全验证清单

- [ ] 项目 .git HEAD 不变；git status 不变；无 index.lock。
- [ ] 非 git 目录可用。
- [ ] 嵌套 repo/submodule 不递归、不触碰。
- [ ] 只恢复记录路径；不删无关未跟踪文件。
- [ ] >8MB 跳过并告知。
- [ ] 超时无残留 git 进程。
- [ ] Windows 无控制台窗口（后续）。

### 7.7 测试

- 单测：hash、创建/恢复、路径过滤、8MB、metadata、prune。
- 集成：临时目录 + 假 HOME；edit/write → 快照 → 改 → restore → 断言。
- 隔离：项目 .git 的 HEAD/status/mtime 不变。
- TUI：改两个文件 → /rewind 代码+对话 → 文件恢复 + 对话截断 + 预填。

### 7.8 规模

450–650 LOC（snapshot 250–350、menu 80–120、测试 150–250）。

## 8. 一起进 rc：C1 配置收敛

- 当前 DEFAULT_CONFIG 61 键；目标可见约 19。
- 审计消费者 → 低频进 DEPRECATED_CONFIG_KEYS（仍读不显示）→ 面板/status/README 同步。
- 禁止删 normalize；不新增抽象。
- 验收：老配置生效；面板两层；README 示例不超过 20 行。

## 9. 发布：2.0.0

- E1 GitHub Release + tag。
- E2 改为：向 piindex.dev（curated，走 issue）与 3 个 awesome-pi 列表提收录；pi-package-index 的 categories 由索引方统一为空，无需 PR。
- E4 README 首屏（badges/GIF/对比表/EN 对齐）；描述改 fullscreen + checkpoints。
- E5 双周节奏；发布周下载约 3.9x（857 vs 219）。
- 指标同上。

## 10. 验证手册

### 10.1 命令

```
npm run ci
npm run test:golden
npm run bench:check
npm pack --dry-run
```

### 10.2 TUI

```
tmux -L ccpub kill-server 2>/dev/null
tmux -L ccpub new-session -d -s t -x 120 -y 46 'cd /home/wjr/pi-fork/pi-cc-extensions && pi --model opencode-cli/opencode/deepseek-v4.1-flash-free --thinking high'
sleep 14
tmux -L ccpub send-keys -t t -l 'prompt'
tmux -L ccpub send-keys -t t C-m
tmux -L ccpub capture-pane -p -t t
```

- Enter = C-m；方向键 Down/Up；Esc = Escape。
- 结束 kill-server，清理新会话 jsonl。
- 测试后查 `grep mode ~/.pi/agent/pi-cc-extensions.json`，防止面板写脏（曾残留 compact）。

### 10.3 性能

```
NODE_OPTIONS='--cpu-prof --cpu-prof-dir=/tmp/prof' pi --session <jsonl>
```

- 主线程是最大 cpuprofile；按 timeDeltas 切片；参考 /tmp/pi-lag/analyze3.mjs。
- 基线：pre 1811ms / post 298ms per 400 keys。

### 10.4 fake git

- 临时 bin/git shim 记录 GIT_OPTIONAL_LOCKS/GIT_TERMINAL_PROMPT。
- 超时：`trap '' TERM; sleep 30`，断言约 6s 返回 undefined 且无残留。

### 10.5 API 速查

- `ctx.navigateTree(targetId,{summarize,customInstructions,replaceInstructions,label})` → `{cancelled}`；busy/缺失 reject。
- `ctx.waitForIdle()`、`ctx.isIdle()`。
- `ctx.sessionManager` 只读：getBranch/getEntries/getTree/getLeafEntry/buildContextEntries/buildSessionProjection/getSessionFile。
- `ctx.ui.select/confirm/input/editor/custom`、notify、setEditorText。
- 会话 JSONL v3：id/parentId 树；compaction 有 firstKeptEntryId。
- fork 开新会话；/rewind 用 navigateTree 同会话。

## 11. 坑

1. 测试读真实配置；面板测试可能写 mode。测后恢复 mode=on。
2. config 导入只读一次；无 watcher；改文件需 /reload。
3. pi 1.6+ render 只读，禁止原地改 lines。
4. 公共路径默认；旧路径用环境变量；测试走 NODE_TEST_CONTEXT。
5. 原型补丁删除被测试与 golden diff 挡。
6. `-ne` 时 opencode 模型不可用；原生基线不带 --model。
7. tmux server 可能被杀；每批重开。
8. 不用 npm version（preversion 全量）。
9. 文档/日志不写密钥。
10. /context 不动；B2 未复现；首帧优化放 2.0.1。

## 12. 文件地图

| 路径 | 作用 |
|---|---|
| extensions/index.ts | 入口与注册顺序 |
| extensions/config/config.ts | Config/DEFAULT_CONFIG 61 键/deprecated/load-save |
| extensions/config/panel.ts | /ccstyle 面板 |
| extensions/feature/rewind/points.ts | 回合提取 |
| extensions/feature/rewind/index.ts | /rewind |
| extensions/renderer/default-mode.ts | 公共 renderer 注册 |
| extensions/renderer/index.ts | /ccstyle、外部 patch 检测 |
| extensions/renderer/tool/ccstyle-tool.ts | 工具卡 |
| extensions/renderer/tool/result.ts | 行缓存 |
| extensions/renderer/compact-*.ts | compact |
| extensions/renderer/mouse/*.ts | 鼠标/sticky |
| extensions/feature/shell/footer.ts | footer |
| extensions/feature/statusline/ | 状态栏 |
| extensions/utils/git-exec.ts | git 探针 |
| extensions/feature/clipboard-*.ts | 粘贴 |
| tests/rewind*.test.ts | A1 测试 |
| tests/golden/ | 37 快照 |

## 13. 新窗口开工清单

1. git status / log，确认基线。
2. 读本文件；确认 mode=on、CI 1000 绿。
3. 做 1.9.0 收口（本地 commit）。
4. 问用户是否 push/publish。
5. 只读原型验证 A2 隔离，再写 snapshot.ts。
6. 每步 ci + golden + TUI，给前后对比。
