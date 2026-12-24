# 配置键参考

`pi-cc-extensions.json`（默认 `~/.pi/agent/pi-cc-extensions.json`）的全部键。
“面板”列 ✓ 表示出现在 `/ccstyle`，其余键仍读值生效，改法见文末。

> 面板另有 `enableStatusline` 开关，存于 `statusline.json`，不在此表。

## Style

| 键 | 默认 | 面板 | 说明 |
|---|---|---|---|
| `mode` | `"on"` | ✓ | `on` / `compact` / `off` 渲染模式 |
| `excludeRenderers` | `[]` | ✓ | 走原生渲染的工具名，大小写不敏感 |
| `diffViewMode` | `"auto"` | ✓ | `auto` / `split` / `unified` |
| `diffIndicatorMode` | `"bars"` | ✓ | `bars` / `classic` / `none` |
| `diffPalette` | `"theme"` | — | `theme` 自适应或 `claude` 固定红绿 |
| `diffSplitMinWidth` | `120` | ✓ | 并排 diff 的最小终端宽度 |
| `editDiffCollapsedLines` | `"auto"` | ✓ | edit 折叠行数；`auto` 或 0–500 |
| `writeDiffCollapsedLines` | `0` | — | write 折叠正文行数 |
| `diffCollapsedPreviewLines` | `"auto"` | — | 折叠预览行数；`auto` 或 0–20 |
| `diffWordWrap` | `true` | — | 长 diff 行是否换行 |
| `expandedPreviewMaxLines` | `40` | — | 展开 TaskList 的最大行数 |
| `expandedInputMaxLines` | `5` | — | 展开工具卡 Input 行数 |
| `expandedOutputMaxLines` | `10` | — | 展开工具卡 Output 行数 |
| `toolLabelClip` | `0` | — | 工具标题截断长度；0 = 按宽度自适应 |

## Thinking

| 键 | 默认 | 面板 | 说明 |
|---|---|---|---|
| `thinkingLiveSummary` | `true` | ✓ | 文档模式：折叠两行 + 展开全文 |
| `useSummaryTitlesAsThinkingTitle` | `true` | — | 用 provider 摘要当活动标题 |
| `previewLines` | `3` | — | 旧版 raw preview 行数 |
| `completedPreviewLines` | `null` | — | 完成后预览行数；`null` 跟随 `previewLines` |
| `animationIntervalMs` | `90` | — | 标题/状态动画间隔 |
| `thinkingExpandedMaxLines` | `200` | — | 旧版 raw preview 的 tail 窗口 |
| `thinkingSummaryLimit` | `0` | — | 折叠状态下的正文行数；0 = 只留状态行 |
| `thinkingDocumentMaxLines` | `0` | — | 展开文档的 tail 窗口；0 = 全文 |
| `showRawThinking` | `false` | ✓ | 兼容键：文档模式始终显示全文 |

## 启动与 UI

| 键 | 默认 | 面板 | 说明 |
|---|---|---|---|
| `showStartupHeader` | `true` | ✓ | 启动 logo + tips |
| `startupAnimation` | `true` | — | mascot 构建动画，每进程一次 |
| `reduceAnimations` | `false` | — | 降低动画 |
| `startupSlogan` | `""` | ✓ | 启动头标语；空串隐藏 |
| `startupSloganColor` | `"accent"` | ✓ | 标颜色槽：accent/success/warning/error/text/muted |
| `quietStartup` | `true` | — | 隐藏 Pi 原生启动列表（下个会话生效） |
| `completionBellAfterSec` | `0` | ✓ | 回合超过 N 秒响铃；0 关闭 |
| `liveToolPreview` | `true` | ✓ | bash/grep 运行中实时预览 |
| `liveToolPreviewLines` | `5` | — | 实时预览尾部行数 |
| `streamThrottleMs` | `100` | — | 流式重绘合并间隔；0 = 每 token 重绘 |
| `stickyUserMessage` | `true` | ✓ | 全屏钉住滚出视口的用户消息 |
| `scrollButtonMode` | `"dock"` | ✓ | `dock` 扩展停靠行 / 原生浮动按钮 |
| `cleanCopy` | `true` | — | 复制时剥掉树线、代码框和展开提示 |

## 功能开关

| 键 | 默认 | 面板 | 说明 |
|---|---|---|---|
| `enableSessionReference` | `true` | — | `@` 引用历史 session |
| `enableSubagentAutocomplete` | `true` | — | `@subagent:` 补全 |
| `enableContextCommand` | `true` | — | `/context` 命令 |
| `enableAgentSummary` | `true` | — | 每回合工具摘要 |
| `enableWorkingMessage` | `true` | — | 底部 Working 行 |
| `enableAliases` | `true` | — | `/clear`、`/exit` 别名 |
| `enableImagePaster` | `true` | — | Linux Ctrl+V 图片粘贴 |
| `enableEscSteer` | `true` | — | 空草稿 Esc 中止并续跑 |
| `enableDoubleEscClear` | `true` | — | 双击 Esc 清空草稿 |
| `enableCompactionProgress` | `true` | — | 压缩进度条 |
| `enableEditorPrefix` | `true` | — | 输入框 ❯ 前缀 |

## Footer

| 键 | 默认 | 面板 | 说明 |
|---|---|---|---|
| `enableCustomFooter` | `true` | — | 上游 footer（`/statusline` 关闭时回退） |
| `footerTokenRate` | `true` | — | 输出速率芯片（上游 footer 与 `/statusline` 共用） |
| `footerTokenRateMode` | `"average"` | — | `average` 全程均值 / `live` 近 1s（两套 footer 共用） |
| `footerTokenRateTtft` | `true` | — | 速率芯片附带 TTFT（两套 footer 共用） |
| `footerSessionTokens` | `false` | — | 会话累计 token 芯片 |
| `footerCurrency` | `"USD"` | ✓ | 成本显示币种 |
| `footerCurrencyRate` | `null` | ✓ | 每 1 成本单位的显示单位数；`null` 只换符号 |
| `footerNerdIcons` | `"auto"` | ✓ | `auto` / `true` / `false` |
| `footerGitStatsMode` | `"working"` | — | `working` 未提交 / `branch` 累计净变化 |
| `footerContextLimit` | `"window"` | ✓ | `window` / `compaction` / `both` |
| `footerHiddenKeys` | `[]` | — | 隐藏的芯片键 |
| `footerLine1Keys` | 见默认配置 | — | 第一行芯片顺序 |
| `footerLine2Keys` | 见默认配置 | — | 第二行芯片顺序 |
| `footerLine3Keys` | `[]` | — | 第三行芯片顺序 |

`footerLine1Keys` 默认 `["model","context","cache","rate","cost","tokens","pi-usage"]`，
`footerLine2Keys` 默认 `["cwd","git"]`。

## Rewind

| 键 | 默认 | 面板 | 说明 |
|---|---|---|---|
| `rewindCodeSnapshots` | `true` | — | `/rewind` 的 shadow-git 代码快照 |

## 改隐藏键

直接编辑 `~/.pi/agent/pi-cc-extensions.json`，保存后重启 pi（或 `/reload`）。
写错的值会被 `normalizeConfig` 回退到默认值，不会阻断启动。
