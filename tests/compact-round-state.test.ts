/**
 * compact 回合状态机矩阵（执行顺序 12 第一步 / 重构计划 P0）。
 *
 * 只断言现有行为，不改实现：
 *
 *   Idle → Streaming ⇄ ExecutingTools → Settling → Settled
 *                  ↘ Aborted / Failed / Detached
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
	AssistantMessageComponent,
	createBashToolDefinition,
	createReadToolDefinition,
	initTheme,
	ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { config } from "../extensions/config/config.ts";
import { installCompactMode } from "../extensions/renderer/compact-mode.ts";
import { WriteExecutionMetadataStore } from "../extensions/renderer/tool/diff/write-execution.ts";
import { clearLiveToolCalls } from "../extensions/renderer/tool/tool-state.ts";

initTheme("dark");

const ui = {
	theme: {
		fg: (_color: string, text: string) => text,
		bold: (text: string) => text,
		italic: (text: string) => text,
	},
	requestRender() {},
} as any;

const BUILT_IN: Record<string, (cwd: string) => any> = {
	bash: createBashToolDefinition,
	read: createReadToolDefinition,
};

function tool(name: string, id: string, args: any = {}) {
	const cwd = process.cwd();
	const definition = BUILT_IN[name]?.(cwd) ?? { name };
	return new ToolExecutionComponent(name, id, args, {}, definition, ui, cwd) as any;
}

const renderText = (component: any, width = 120): string[] =>
	component
		.render(width)
		.map((line: string) =>
			line
				.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
				.replace(/\x1b\][^\x07]*\x07/g, "")
				.trim(),
		)
		.filter((line: string) => line);

const settleFold = () => new Promise((resolve) => setTimeout(resolve, 350));

function installHooks(options: { isIdle?: () => boolean } = {}) {
	const previousMode = config.mode;
	config.mode = "compact";
	const hooks = installCompactMode({
		writeMetadata: new WriteExecutionMetadataStore(),
		isIdle: options.isIdle,
	});
	return {
		hooks,
		restore() {
			config.mode = previousMode;
			hooks.shutdown();
			clearLiveToolCalls();
		},
	};
}

function assistant(message: any, streaming = false) {
	const component = new AssistantMessageComponent(message, streaming) as any;
	component.updateContent(message, streaming);
	return component;
}

const summaryLine = (component: any): string | undefined =>
	renderText(component).find((line) => /^(?:Running\.\.\.|Ran for)/.test(line));

test("回合状态机：Streaming → ExecutingTools → Settled（工具收尾才翻 Ran for）", async () => {
	const { hooks, restore } = installHooks();
	try {
		const timestamp = Date.now();
		const message = {
			role: "assistant",
			timestamp,
			stopReason: "toolUse",
			content: [
				{ type: "thinking", thinking: "plan" },
				{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "echo hi" } },
			],
		};
		const component = assistant(message, true);
		assert.match(summaryLine(component) ?? "", /^Running\.\.\./, "Streaming 态应是 Running");

		const bash = tool("bash", "b1", { command: "echo hi" });
		bash.executionStarted = true;
		bash.updateDisplay();
		assert.match(summaryLine(component) ?? "", /^Running\.\.\./, "ExecutingTools 态仍是 Running");

		hooks.settleFinishedRound();
		assert.match(summaryLine(component) ?? "", /^Running\.\.\./, "工具未收尾不能 Settled");

		// 消息流结束 + 工具落定：挂起的收尾请求兑现。
		component.updateContent(message, false);
		bash.updateResult({ content: [{ type: "text", text: "hi" }], isError: false });
		assert.match(summaryLine(component) ?? "", /^Ran for/, "工具收尾后进入 Settled");

		await settleFold();
		assert.match(summaryLine(component) ?? "", /^Ran for/, "静默期结束后保持 Ran for");
	} finally {
		restore();
	}
});

test("回合状态机：Aborted（stopReason=aborted）定稿并外露状态行", () => {
	const { restore } = installHooks();
	try {
		const message = {
			role: "assistant",
			timestamp: Date.now(),
			stopReason: "aborted",
			errorMessage: "Operation aborted",
			content: [{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "sleep" } }],
		};
		const component = assistant(message);
		const lines = renderText(component);
		assert.match(summaryLine(component) ?? "", /^Ran for/, "abort 后不应停在 Running");
		assert.ok(
			lines.includes("Operation aborted"),
			`abort 状态应挂在摘要外层: ${JSON.stringify(lines)}`,
		);
	} finally {
		restore();
	}
});

test("回合状态机：Failed（stopReason=error）落 Error 文本并定稿", () => {
	const { restore } = installHooks();
	try {
		const message = {
			role: "assistant",
			timestamp: Date.now(),
			stopReason: "error",
			errorMessage: "boom",
			content: [{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "false" } }],
		};
		const component = assistant(message);
		const lines = renderText(component);
		assert.match(summaryLine(component) ?? "", /^Ran for/, "error 后不应停在 Running");
		assert.ok(
			lines.some((line) => /Error: boom/.test(line)),
			`error 文本应外露: ${JSON.stringify(lines)}`,
		);
	} finally {
		restore();
	}
});

test("回合状态机：Detached —— 最终正文不并入摘要行，上一回合定稿", () => {
	const { restore } = installHooks();
	try {
		const timestamp = Date.now();
		const toolMessage = {
			role: "assistant",
			timestamp,
			stopReason: "toolUse",
			content: [{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "echo" } }],
		};
		const toolComponent = assistant(toolMessage);
		const bash = tool("bash", "b1", { command: "echo" });
		bash.executionStarted = true;
		bash.updateDisplay();
		bash.updateResult({ content: [{ type: "text", text: "ok" }], isError: false });
		assert.match(summaryLine(toolComponent) ?? "", /^(?:Running\.\.\.|Ran for)/);

		const finalMessage = {
			role: "assistant",
			timestamp: timestamp + 1000,
			content: [
				{ type: "thinking", thinking: "done" },
				{ type: "text", text: "final answer" },
			],
		};
		const final = assistant(finalMessage);
		assert.match(renderText(final).join("\n"), /final answer/, "最终正文应原生渲染");
		assert.equal(summaryLine(final), undefined, "最终正文不挂摘要行");
		assert.match(summaryLine(toolComponent) ?? "", /^Ran for/, "上一回合应定稿");
	} finally {
		restore();
	}
});

test("回合状态机：回放结束 settleIdleRound 把末尾回合从 Running 收成 Ran for", () => {
	const { hooks, restore } = installHooks({ isIdle: () => true });
	try {
		const message = {
			role: "assistant",
			timestamp: Date.now(),
			stopReason: "toolUse",
			content: [
				{ type: "thinking", thinking: "plan" },
				{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "echo" } },
			],
		};
		const component = assistant(message, true);
		component.updateContent(message, false);
		assert.match(summaryLine(component) ?? "", /^Running\.\.\./, "会话空闲前仍是 Running");

		hooks.settleIdleRound();
		assert.match(summaryLine(component) ?? "", /^Ran for/, "空闲收尾后应落成 Ran for");
	} finally {
		restore();
	}
});
