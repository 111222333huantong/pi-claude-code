import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { config } from "./config/config.ts";
import agentSummary from "./feature/agent-summary/index.ts";
import clipboardPaste from "./feature/clipboard-paste.ts";
import { installCompactThinking } from "./feature/compact-thinking.ts";
import compactionProgress from "./feature/compaction-progress.ts";
import context from "./feature/context.ts";
import registerDoubleEscClear from "./feature/double-esc-clear.ts";
import registerEscSteer from "./feature/esc-steer.ts";
import { registerAgentTitles } from "./feature/reference/agent-titles.ts";
import sessionReference from "./feature/reference/index.ts";
// feature
import agentAutocomplete from "./feature/reference/subagent.ts";
import registerRewind from "./feature/rewind/index.ts";
// shell
import piAliases from "./feature/shell/aliases.ts";
import { installFlushDockedBash } from "./feature/shell/flush-docked-bash.ts";
import customFooter from "./feature/shell/footer.ts";
import { registerLoadedCommand } from "./feature/shell/loaded-stats.ts";
import { applyPromptEditor } from "./feature/shell/prompt-editor.ts";
import piStartupHeader, { installEarlyStartupHeader } from "./feature/shell/startup-header.ts";
import workingMessage from "./feature/shell/working-message.ts";
import workingRow from "./feature/shell/working-row.ts";
import { readStatuslineConfig } from "./feature/statusline/config.ts";
import registerStatusline from "./feature/statusline/index.ts";

// renderer
import claudeCodeStyle, { getCompactThinkingConfig } from "./renderer/index.ts";
import { installRuntimeOwner } from "./runtime/owner.ts";
import { leakProbe } from "./utils/leak-probe.ts";

export default function (pi: ExtensionAPI): void {
	// Runtime 所有权层最先装：session_start 先开 scope，session_shutdown 先清会话资源。
	const runtime = installRuntimeOwner(pi);
	runtime.on("session_start", () => {
		runtime.beginSession();
	});
	runtime.on("session_shutdown", (event) => {
		runtime.endSession(event.reason);
	});
	// shell chrome
	if (config.enableAliases) piAliases(pi);
	installFlushDockedBash();
	installEarlyStartupHeader();
	piStartupHeader(pi);
	// /loaded 常驻（与 header 开关无关，resume 进来的旧会话也要能查）。
	registerLoadedCommand(pi);
	// 图片粘贴：Linux 上接管 Ctrl+V，插入 `[Image N]` 占位并在提交时挂附件。
	clipboardPaste(pi);
	registerStatusline(pi);
	if (config.enableWorkingMessage) {
		workingMessage(pi);
		// 0.85+ 把 spinner 塞进 editor 边框；关掉内嵌回到 0.84 独立行。
		workingRow(pi);
	}
	// Esc 双件套：链式包裹 handleInput，注册在 working-row 之后；
	// 两者按草稿空/非空互斥，顺序无关。
	if (config.enableEscSteer) registerEscSteer(pi);
	if (config.enableDoubleEscClear) registerDoubleEscClear(pi);
	// compaction 进度条 + 结果规模回填（working-row 之后，Loader patch 链外层）。
	if (config.enableCompactionProgress) compactionProgress(pi);
	// 上游 footer 与本 fork 状态栏互斥：状态栏开则用状态栏（默认），
	// 关了才回退到上游 footer（再关则 Pi 原生 footer）。
	if (!readStatuslineConfig().enabled && config.enableCustomFooter) customFooter(pi);

	// 输入框 ❯ 提示符：session_start 时按配置应用；setEditorComponent 是一次性替换。
	pi.on("session_start", (_event, ctx) => {
		applyPromptEditor(ctx);
	});

	// 泄漏探针：仅 CCSTYLE_LEAK_PROBE=1 时写 JSONL，用于 /reload 资源归因。
	pi.on("session_start", (event) => {
		leakProbe("session_start", { reason: event.reason });
	});
	pi.on("session_shutdown", (event) => {
		leakProbe("session_shutdown", { reason: event.reason });
	});

	// render stack：thinking controller 直接交给 style 作 query
	claudeCodeStyle(pi, undefined, installCompactThinking(pi, getCompactThinkingConfig()));

	// features
	if (config.enableContextCommand) context(pi);
	registerRewind(pi);
	if (config.enableSessionReference) sessionReference(pi);
	if (config.enableSubagentAutocomplete) agentAutocomplete(pi);
	// agent_id → 标题映射（工具卡不再显示裸 UUID；无开关，常驻但仅内存 Map）。
	registerAgentTitles(pi);
	if (config.enableAgentSummary) agentSummary(pi);
}
