import assert from "node:assert/strict";
import "./helpers/truecolor-env.ts";
import { join } from "node:path";
import test from "node:test";

import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { Text, visibleWidth } from "@earendil-works/pi-tui";

import {
	config,
	EXCLUDE_RENDERER_CANDIDATES,
	isExcludedRenderer,
	mergeExcludeRendererCandidates,
	withExcludeRendererToggle,
} from "../extensions/config/config.ts";
import { installDefaultMode } from "../extensions/renderer/default-mode.ts";
import claudeCodeStyleExtension, {
	isMcpToolDefinition,
	preservesOriginalRenderer,
} from "../extensions/renderer/index.ts";
import { WriteExecutionMetadataStore } from "../extensions/renderer/tool/diff/index.ts";
import { publicToolDefinition } from "./helpers/public-tool.ts";

initTheme("dark");

for (const mode of ["on", "compact"] as const) {
	test(`${mode} renders tools with renderer-only definitions`, async () => {
		const previousMode = config.mode;
		const events = new Map<string, Function>();
		claudeCodeStyleExtension(
			{
				registerCommand() {},
				registerShortcut() {},
				on(name: string, handler: Function) {
					events.set(name, handler);
				},
			} as any,
			{ mode },
		);
		const ui = {
			theme: { fg: (_color: string, text: string) => text },
			setStatus() {},
			requestRender() {},
		};
		const ctx = { mode: "tui", hasUI: true, ui } as any;
		// Pi 1.0.3 accepts ToolRenderers without name/label; the object may be shared.
		const renderers = { renderCall: () => new Text("original", 0, 0) };
		try {
			await events.get("session_start")?.({}, ctx);
			for (const name of ["read", "bash", "custom_lookup"]) {
				const component = new ToolExecutionComponent(
					name,
					`${mode}-${name}`,
					{},
					{},
					publicToolDefinition(name, renderers),
					ui as any,
					process.cwd(),
				);
				const title = { read: "Read", bash: "Bash", custom_lookup: "Custom Lookup" }[name]!;
				if (mode === "on") {
					assert.match(component.render(100).join("\n"), new RegExp(title));
				} else {
					assert.deepEqual(component.render(100), [], "compact hides collapsed tool rows");
				}
				component.updateResult({ content: [{ type: "text", text: "done" }], isError: false });
				for (const expanded of [false, true]) {
					component.setExpanded(expanded);
					const output = component.render(100).join("\n");
					if (mode === "compact" && !expanded) {
						assert.equal(output, "");
						continue;
					}
					assert.match(output, new RegExp(title));
					// read 句子式（Read 1 line），其余保持计数式。
					const expectedRow = name === "read" ? /Read 1 line/ : /1 line returned/;
					assert.match(output, expanded ? /done/ : expectedRow);
				}
			}
			assert.equal("name" in renderers, false, "wrapping does not mutate Pi's renderers");
		} finally {
			await events.get("session_shutdown")?.({}, ctx);
			config.mode = previousMode;
		}
	});
}

for (const kind of ["prototype", "non-enumerable"] as const) {
	test(`off mode preserves ${kind} renderer methods after wrapping`, async () => {
		const previousMode = config.mode;
		const events = new Map<string, Function>();
		claudeCodeStyleExtension(
			{
				registerCommand() {},
				registerShortcut() {},
				on(name: string, handler: Function) {
					events.set(name, handler);
				},
			} as any,
			{ mode: "on" },
		);
		const ui = {
			theme: { fg: (_color: string, text: string) => text },
			setStatus() {},
			requestRender() {},
		};
		const ctx = { mode: "tui", hasUI: true, ui } as any;
		const methods = {
			renderCall: () => new Text("original call", 0, 0),
			renderResult: () => new Text("original result", 0, 0),
		};
		const renderers =
			kind === "prototype"
				? Object.create(methods)
				: Object.defineProperties(
						{},
						{
							renderCall: { value: methods.renderCall },
							renderResult: { value: methods.renderResult },
						},
					);
		const descriptors = Object.getOwnPropertyDescriptors(renderers);
		try {
			await events.get("session_start")?.({}, ctx);
			const component = new ToolExecutionComponent(
				"custom_lookup",
				"preserve-methods",
				{},
				{},
				publicToolDefinition("custom_lookup", renderers),
				ui as any,
				process.cwd(),
			) as any;
			const call = component.getCallRenderer();
			const result = component.getResultRenderer();
			assert.match(component.render(100).join("\n"), /Custom Lookup/);
			config.mode = "off";
			assert.match(call({}, ui.theme, {}).render(100).join("\n"), /original call/);
			assert.match(
				result({ content: [], isError: false }, {}, ui.theme, {}).render(100).join("\n"),
				/original result/,
			);
			component.invalidate();
			assert.match(component.render(100).join("\n"), /original call/);
			assert.deepEqual(Object.getOwnPropertyDescriptors(renderers), descriptors);
		} finally {
			await events.get("session_shutdown")?.({}, ctx);
			config.mode = previousMode;
		}
	});
}

test("claude-code-style registers the write override at session_start", async () => {
	const registeredTools: unknown[] = [];
	const events = new Map<string, Function[]>();
	const pi = {
		registerTool(tool: unknown) {
			registeredTools.push(tool);
		},
		registerCommand() {},
		registerShortcut() {},
		on(name: string, handler: Function) {
			const list = events.get(name) ?? [];
			list.push(handler);
			events.set(name, list);
		},
	};
	const emit = async (name: string, event: unknown, ctx: unknown) => {
		for (const handler of events.get(name) ?? []) await handler(event, ctx);
	};

	claudeCodeStyleExtension(pi as any);

	// 加载阶段不注册 write override：此时其他扩展（如 pi-spark）尚未加载，
	// 直接注册会与对方撞名。延后到 session_start 之后一拍，等所有扩展注册完再检测。
	assert.deepEqual(
		registeredTools.map((tool: any) => tool.name),
		[],
	);
	await emit("session_start", {}, { mode: "print", hasUI: false });
	assert.deepEqual(
		registeredTools.map((tool: any) => tool.name),
		[],
	);
	// 延后一拍：等所有扩展的 session_start 跑完，确认没有外部 write 后才注册。
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(
		registeredTools.map((tool: any) => tool.name),
		["write"],
	);
	await emit("session_shutdown", {}, { ui: { setStatus() {} } });
});

test("expanded ccstyle tools use Pi's native background card", async () => {
	const events = new Map<string, Function>();
	const pi = {
		registerCommand() {},
		registerShortcut() {},
		on(name: string, handler: Function) {
			events.set(name, handler);
		},
	};
	claudeCodeStyleExtension(pi as any, { mode: "on" });
	// 公开 renderer 的展开底色来自 Pi 全局 dark 主题（不再是 ui.theme 桩）。
	const CARD_BG_ANSI: Record<string, string> = {
		toolPendingBg: "\x1b[48;2;52;56;58m",
		toolSuccessBg: "\x1b[48;2;37;65;49m",
		toolErrorBg: "\x1b[48;2;91;40;42m",
	};
	const cardBgAnsi = (slot: string) => CARD_BG_ANSI[slot] ?? "\x1b[48;2;90;90;90m";
	const ui = {
		theme: {
			fg: (_color: string, text: string) => text,
			bg: (slot: string, text: string) => `${cardBgAnsi(slot)}${text}\x1b[49m`,
		},
		setStatus() {},
		requestRender() {},
	};
	const ctx = { mode: "tui", hasUI: true, ui } as any;
	try {
		await events.get("session_start")?.({}, ctx);
		const command =
			`rg -n "writeMethod|replaceMethod" '${"C:/Users/example/node_modules/".repeat(5)}pi-compat.ts' ` +
			`'C:/Users/example/node_modules/pi-zentui/extensions/zentui/fixed-editor/compositor.ts'`;
		const component = new ToolExecutionComponent(
			"bash",
			"native-card",
			{ command },
			{},
			publicToolDefinition("bash"),
			ui as any,
			process.cwd(),
		) as any;
		assert.match(
			component
				.render(100)
				.join("\n")
				.replace(/\x1b\[[0-9;]*m/g, ""),
			/● Bash /,
			"queued tools show a static dot before execution starts",
		);
		assert.doesNotMatch(
			component.render(100).join("\n"),
			/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/,
			"queued rows do not animate",
		);
		component.markExecutionStarted();
		component.updateDisplay();
		assert.match(
			component
				.render(100)
				.join("\n")
				.replace(/\x1b\[[0-9;]*m/g, ""),
			/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Bash /,
			"single tools use the shared Braille loader once running",
		);
		component.updateResult({
			content: [{ type: "text", text: "first line\nsecond line\nthird line" }],
			isError: false,
		});
		assert.equal(component.children.includes(component.selfRenderContainer), true);
		const collapsedLines = component
			.render(100)
			.map((line: string) => line.replace(/\x1b\[[0-9;]*m/g, ""));
		const collapsedCall = collapsedLines.find((line: string) => line.includes("✓ Bash "));
		const collapsedOutput = collapsedLines.filter((line: string) => line.includes("↳"));
		assert.ok(collapsedCall);
		assert.ok(collapsedOutput.length === 1);
		assert.ok(visibleWidth(collapsedCall) <= 80, "collapsed input uses 80% of the viewport");
		assert.ok(
			collapsedOutput.every((line: string) => visibleWidth(line) <= 80),
			"collapsed output uses 80% of the viewport",
		);
		component.setExpanded(true);
		// 公开 renderer（renderShell=self）的展开内容在 selfRenderContainer 内，
		// 不再走 Pi 的原生 contentBox。
		assert.equal(component.children.includes(component.selfRenderContainer), true);
		assert.equal(component.children.includes(component.contentBox), false);

		// /reload can leave the previous module's result component attached briefly.
		// A structurally compatible stale view must be replaced, not reused.
		const staleResult = {
			getInputBody: () => "legacy input",
			getOutputBody: () => "legacy output",
			setHoveredSection() {},
			setContent() {},
			render: () => ["legacy full-width body"],
			invalidate() {},
		};
		component.resultRendererComponent = staleResult;
		component.invalidate();
		assert.notEqual(
			component.resultRendererComponent,
			staleResult,
			"a structurally compatible stale result component must be replaced, not reused",
		);
		assert.ok(component.resultRendererComponent);
		const refreshed = component.render(100).join("\n");
		assert.match(refreshed, /first line/, "stale result is replaced by real output");
		assert.doesNotMatch(refreshed, /legacy full-width body/);

		const cardLines = component.render(60);
		// 成功的工具展开后整卡用成功底色。
		assert.ok(cardLines.some((line: string) => line.includes(cardBgAnsi("toolSuccessBg"))));
		assert.ok(
			cardLines.every((line: string) => !line.includes(cardBgAnsi("toolErrorBg"))),
			"a successful tool leaves no error background",
		);
		const callLine = cardLines.find((line: string) =>
			line.replace(/\x1b\[[0-9;]*m/g, "").includes("Bash "),
		);
		assert.ok(callLine);
		assert.equal(
			visibleWidth(callLine),
			60,
			"background card title stays within its full-width row",
		);
		const plainCallLine = callLine.replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
		// input 摘要与多 tool 一致：从头截断（保留开头，省略尾部），默认上限 100 字符
		assert.match(plainCallLine, /✓ Bash .*…$/);
		assert.doesNotMatch(plainCallLine, /compositor\.ts'$/);
		assert.doesNotMatch(callLine, /\x1b\[0m/, "tool title must not reset the card background");

		// 失败后整卡改用失败底色，成功底色不留在任何一行。
		component.updateResult({
			content: [{ type: "text", text: "failed" }],
			isError: true,
		});
		component.invalidate();
		const repainted = component.render(60);
		assert.ok(
			repainted.some((line: string) => line.includes(cardBgAnsi("toolErrorBg"))),
			"a failed tool paints the error background",
		);
		assert.ok(
			repainted.every((line: string) => !line.includes(cardBgAnsi("toolSuccessBg"))),
			"the success background leaves no expanded row behind",
		);
		component.setExpanded(false);
		assert.equal(component.children.includes(component.selfRenderContainer), true);

		const longPath = join(
			process.cwd(),
			"extensions",
			"very-long-feature-name",
			"nested-renderer-implementation",
			"target-file.ts",
		);
		const read = new ToolExecutionComponent(
			"read",
			"path-summary",
			{ path: longPath },
			{},
			publicToolDefinition("read"),
			ui as any,
			process.cwd(),
		) as any;
		const readCall = read
			.render(55)
			.map((line: string) => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""))
			.find((line: string) => line.includes("Read"));
		assert.match(readCall!, /Read extensions.*…[\\/]target-file\.ts$/);
		assert.doesNotMatch(
			readCall!,
			new RegExp(process.cwd().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
		);

		const edit = new ToolExecutionComponent(
			"edit",
			"inset-edit-marker",
			{ path: "sample.ts" },
			{},
			publicToolDefinition("edit"),
			ui as any,
			process.cwd(),
		) as any;
		edit.updateResult({
			content: [],
			details: { diff: "@@ -1 +1 @@\n-old\n+new" },
			isError: false,
		});
		const editMarker = edit
			.render(100)
			.map((line: string) => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""))
			.find((line: string) => line.includes("↳"));
		assert.match(editMarker!, /^ {3}↳/, "rich diff marker is nested two columns inside the tool");
	} finally {
		await events.get("session_shutdown")?.({}, ctx);
	}
});

test("MCP detection, titles, details, and custom tools use the global wrapper", async () => {
	const previousOutputLines = config.expandedOutputMaxLines;
	config.expandedOutputMaxLines = 80;
	assert.equal(isMcpToolDefinition({}, "mcp__filesystem__read_file"), true);
	// 名字里没有 mcp 片段时靠 adapter 的 label 判定
	assert.equal(isMcpToolDefinition({ label: "MCP: read_file" }, "read_file"), true);
	assert.equal(isMcpToolDefinition({ label: "read" }, "read"), false);
	assert.equal(isMcpToolDefinition({}, "remote"), false);
	assert.equal(isMcpToolDefinition({}, "github_search_code"), false);

	const events = new Map<string, Function>();
	claudeCodeStyleExtension(
		{
			registerCommand() {},
			registerShortcut() {},
			on(name: string, handler: Function) {
				events.set(name, handler);
			},
		} as any,
		{ mode: "on" },
	);
	const ui = {
		theme: { fg: (_color: string, text: string) => text },
		setStatus() {},
		requestRender() {},
	};
	const ctx = { mode: "tui", hasUI: true, ui } as any;
	try {
		await events.get("session_start")?.({}, ctx);
		for (const [name, expected] of [
			// MCP 工具标题用真实工具名
			["mcp__filesystem__read_file", "mcp__filesystem__read_file"],
			["openai_custom_search", "Openai Custom Search"],
			["custom_lookup", "Custom Lookup"],
		] as const) {
			const component = new ToolExecutionComponent(
				name,
				`${name}-id`,
				{},
				{},
				publicToolDefinition(name, { name }),
				ui as any,
				process.cwd(),
			) as any;
			const shared = { value: 1n };
			const details: any = { first: shared, second: shared };
			details.self = details;
			component.updateResult({
				content: [
					{ type: "text", text: "first block" },
					{ type: "image", data: "ignored" },
					{ type: "text", text: "second block" },
				],
				details,
				isError: false,
			});
			const collapsed = component.render(100).join("\n");
			assert.match(collapsed, new RegExp(expected));
			assert.match(collapsed, /2 lines returned.*click to show more/);
			component.setExpanded(true);
			const expanded = component.render(100).join("\n");
			assert.match(expanded, /first block[\s\S]*second block[\s\S]*Details:/);
			assert.match(expanded, /1n/);
			assert.match(expanded, /Circular/);
		}

		const agentResult = new ToolExecutionComponent(
			"get_subagent_result",
			"agent-result-id",
			{ agent_id: "agent-123" },
			{},
			publicToolDefinition("get_subagent_result", { name: "get_subagent_result" }),
			ui as any,
			process.cwd(),
		) as any;
		assert.match(
			agentResult
				.render(100)
				.join("\n")
				.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
			/Get Subagent Result agent-123/,
		);

		for (const [name, args, expected] of [
			["Agents", { description: "review changes" }, "Subagents review changes"],
			["Skill", { name: "deploy" }, "Skill deploy"],
			["EnterPlanMode", {}, "Enter Plan Mode enable read-only planning"],
			["ExitPlanMode", {}, "Exit Plan Mode present plan"],
			["TaskCreate", { subject: "Fix tests" }, "Task Create Fix tests"],
			["TaskList", {}, "Task List task list"],
			["TaskGet", { taskId: "12" }, "Task Get 12"],
			["TaskUpdate", { task_id: "13" }, "Task Update 13"],
			["TaskOutput", { task_id: "bg-1" }, "Task Output bg-1"],
			["TaskStop", { taskId: "bg-2" }, "Task Stop bg-2"],
			["TaskExecute", { task_ids: ["1", "2"] }, "Task Execute 1 (+1 tasks)"],
		] as const) {
			const external = new ToolExecutionComponent(
				name,
				`${name}-summary`,
				args,
				{},
				publicToolDefinition(name, { name }),
				ui as any,
				process.cwd(),
			) as any;
			assert.match(
				external
					.render(160)
					.join("\n")
					.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
				new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
			);
		}

		const taskList = new ToolExecutionComponent(
			"TaskList",
			"task-list-result",
			{},
			{},
			publicToolDefinition("TaskList", { name: "TaskList" }),
			ui as any,
			process.cwd(),
		) as any;
		taskList.updateResult({
			content: [
				{ type: "text", text: "#1 [completed] Done\n#2 [in_progress] Working\n#3 [pending] Next" },
			],
			isError: false,
		});
		assert.match(
			taskList.render(120).join("\n"),
			/3 tasks · 1 in progress · 1 pending · 1 completed/,
		);
		taskList.setExpanded(true);
		assert.match(
			taskList
				.render(120)
				.join("\n")
				.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
			/#1 completed Done[\s\S]*#2 in_progress Working/,
		);

		const taskCreate = new ToolExecutionComponent(
			"TaskCreate",
			"task-create-result",
			{ subject: "Fix tests" },
			{},
			publicToolDefinition("TaskCreate", { name: "TaskCreate" }),
			ui as any,
			process.cwd(),
		) as any;
		taskCreate.updateResult({
			content: [{ type: "text", text: "Task #7 created successfully: Fix tests" }],
			isError: false,
		});
		taskCreate.setExpanded(true);
		assert.match(
			taskCreate
				.render(120)
				.join("\n")
				.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
			/Created task #7 Fix tests/,
		);

		const duplicate = new ToolExecutionComponent(
			"custom",
			"duplicate",
			{},
			{},
			publicToolDefinition("custom", { name: "custom" }),
			ui as any,
			process.cwd(),
		) as any;
		duplicate.updateResult({
			content: [{ type: "text", text: "same" }],
			details: "same",
			isError: false,
		});
		duplicate.setExpanded(true);
		assert.doesNotMatch(duplicate.render(100).join("\n"), /Details:/);
	} finally {
		config.expandedOutputMaxLines = previousOutputLines;
		await events.get("session_shutdown")?.({}, ctx);
	}
});

test("ccstyle is the default renderer and exclusions preserve dedicated renderers", () => {
	const builtIn = {
		name: "edit",
		renderShell: "self",
		renderCall() {},
		renderResult() {},
	};

	assert.equal(
		preservesOriginalRenderer({ name: "edit", renderCall() {} }, "edit", builtIn, []),
		false,
	);
	assert.equal(
		preservesOriginalRenderer({ name: "edit", renderCall() {} }, "edit", builtIn, ["edit"]),
		true,
	);
	assert.equal(preservesOriginalRenderer(undefined, "edit", builtIn, ["edit"]), true);
	assert.equal(
		preservesOriginalRenderer({ name: "custom" }, "custom", undefined, ["custom"]),
		false,
	);
	assert.equal(preservesOriginalRenderer(undefined, "Agent"), false);
	// 设置面板候选是 "agent"；pi-subagents 运行时工具名是 "Agent"。
	assert.equal(isExcludedRenderer("Agent", ["agent"]), true);
	assert.equal(isExcludedRenderer("agent", ["Agent"]), true);
	assert.equal(
		preservesOriginalRenderer(
			{ name: "Agent", renderShell: "self", renderCall() {}, renderResult() {} },
			"Agent",
			undefined,
			["agent"],
		),
		true,
	);
	assert.equal(
		preservesOriginalRenderer(
			{ name: "Agent", renderShell: "self", renderCall() {}, renderResult() {} },
			"Agent",
			undefined,
			["bash"],
		),
		false,
	);
	assert.deepEqual(withExcludeRendererToggle(["Agent", "bash"], "agent", true), ["agent", "bash"]);
	assert.deepEqual(withExcludeRendererToggle(["Agent", "bash"], "agent", false), ["bash"]);
	// 面板候选按大小写不敏感去重：名单存过 Agent 时 agent 只留一行（候选在前，保留小写写法）。
	assert.deepEqual(
		mergeExcludeRendererCandidates(["Agent"]).filter((name) => name.toLowerCase() === "agent"),
		["agent"],
	);
	assert.deepEqual(
		mergeExcludeRendererCandidates(["bash"]),
		[...EXCLUDE_RENDERER_CANDIDATES].sort((a, b) => a.localeCompare(b)),
	);
	assert.equal(mergeExcludeRendererCandidates(["Custom"]).includes("Custom"), true);
});

test("Agent uses the ccstyle renderer under ccstyle", async () => {
	const events = new Map<string, Function>();
	const pi = {
		registerCommand() {},
		registerShortcut() {},
		on(name: string, handler: Function) {
			events.set(name, handler);
		},
	};
	claudeCodeStyleExtension(pi as any);
	const extensionTheme = { fg: (_color: string, text: string) => text };
	const ui = {
		theme: extensionTheme,
		setStatus() {},
		requestRender() {},
	};
	const ctx = { mode: "tui", hasUI: true, ui };
	await events.get("session_start")?.({}, ctx);
	const definition = {
		name: "Agent",
		renderShell: "default",
		renderCall: () => new Text("agent dedicated call", 0, 0),
		renderResult: () => new Text("agent dedicated result", 0, 0),
	};
	const component = new ToolExecutionComponent(
		"Agent",
		"agent-renderer",
		{ description: "review changes", subagent_type: "explorer" },
		{},
		publicToolDefinition("Agent", definition),
		ui as any,
		process.cwd(),
	) as any;
	component.updateResult({ content: [{ type: "text", text: "raw" }], isError: false });
	const output = component.render(100).join("\n");
	// ccstyle 接管后：标题写 `Subagent explorer`，描述进 payload；原渲染器的文本不出现。
	assert.doesNotMatch(output, /agent dedicated/);
	assert.match(output, /Subagent explorer/);
	assert.match(output, /review changes/);
	await events.get("session_shutdown")?.({}, ctx);
});

for (const [status, label] of [
	["completed", "Done"],
	["steered", "Wrapped up (turn limit)"],
] as const) {
	test(`Agent ${status} collapsed results show statistics once`, () => {
		const previousMode = config.mode;
		config.mode = "on";
		const hooks = installDefaultMode(new WriteExecutionMetadataStore());
		try {
			const ui = { theme: { fg: (_color: string, text: string) => text }, requestRender() {} };
			const component = new ToolExecutionComponent(
				"Agent",
				`agent-stats-${status}`,
				{ description: "review changes", subagent_type: "explorer" },
				{},
				publicToolDefinition("Agent"),
				ui as any,
				process.cwd(),
			);
			component.updateResult({
				content: [{ type: "text", text: "Reviewed the changes." }],
				isError: false,
				details: {
					status,
					turnCount: 3,
					toolUses: 8,
					totalTokens: 12400,
					durationMs: 12300,
				},
			});
			const rows = component
				.render(240)
				.map((line) => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd());
			assert.deepEqual(
				rows.filter((line) => line.includes("↳")),
				[`   ↳ ${label} · 3 turns · 8 tool uses · 12.4k token · 12.3s`],
			);
		} finally {
			hooks.shutdown();
			config.mode = previousMode;
		}
	});
}
