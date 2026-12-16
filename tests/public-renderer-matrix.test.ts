import assert from "node:assert/strict";
import test from "node:test";
import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { config, normalizeConfig, setConfig } from "../extensions/config/config.ts";
import claudeCodeStyle from "../extensions/renderer/index.ts";
import { setMessageDisplayTheme } from "../extensions/renderer/tool/message-display.ts";
import { stripAnsi } from "./golden/harness.ts";

initTheme("dark");

const plainTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
	italic: (text: string) => text,
	underline: (text: string) => text,
	getFgAnsi: () => "",
	getBgAnsi: () => "",
};

const ui = {
	theme: plainTheme,
	setStatus() {},
	requestRender() {},
	getToolsExpanded: () => false,
};

async function bootPublic(): Promise<{
	definition: (name: string) => any;
	shutdown: () => Promise<void>;
}> {
	const events = new Map<string, Array<(...args: any[]) => any>>();
	let resolver: ((name: string, next: () => any) => any) | undefined;
	const pi = {
		registerCommand() {},
		registerShortcut() {},
		registerTool() {},
		registerToolRenderer(value: (name: string, next: () => any) => any) {
			resolver = value;
		},
		on(name: string, handler: (...args: any[]) => any) {
			const list = events.get(name) ?? [];
			list.push(handler);
			events.set(name, list);
		},
	};
	process.env.CCSTYLE_PUBLIC_TOOL_RENDERER = "1";
	claudeCodeStyle(pi as any, { mode: "on" });
	const ctx = { mode: "tui", hasUI: true, ui, isIdle: () => true };
	for (const handler of events.get("session_start") ?? []) await handler({}, ctx);
	setMessageDisplayTheme(plainTheme as any);
	return {
		definition: (name: string) => resolver?.(name, () => ({ name })),
		async shutdown() {
			for (const handler of events.get("session_shutdown") ?? []) await handler({}, ctx);
			delete process.env.CCSTYLE_PUBLIC_TOOL_RENDERER;
		},
	};
}

function makeBash(definition: any): any {
	const component: any = new ToolExecutionComponent(
		"bash",
		"matrix-bash",
		{ command: "npm test" },
		{},
		definition,
		ui as any,
		process.cwd(),
	);
	component.updateResult({
		content: [{ type: "text", text: "pass 832\nfail 0" }],
		isError: false,
	});
	return component;
}

function linesOf(component: any, width: number): string[] {
	return component.render(width).map((line: string) => stripAnsi(String(line)));
}

test("public renderer: 缩放与展开保持卡片结构", async () => {
	const boot = await bootPublic();
	try {
		const definition = boot.definition("bash");
		assert.equal(definition.renderShell, "self");
		const component = makeBash(definition);

		for (const width of [60, 80, 120]) {
			const lines = linesOf(component, width);
			assert.ok(
				lines.some((line) => line.includes("Bash") && line.includes("npm test")),
				`width ${width} keeps the call title`,
			);
			assert.ok(
				lines.every((line) => line.length <= width),
				`width ${width} stays inside the viewport`,
			);
		}

		component.setExpanded(true);
		const expanded = linesOf(component, 80);
		assert.ok(
			expanded.some((line) => line.includes("Input")),
			"expanded card shows the Input section",
		);
		assert.ok(
			expanded.some((line) => line.includes("pass 832")),
			"expanded card shows the output body",
		);

		component.setExpanded(false);
		const collapsed = linesOf(component, 80);
		assert.ok(
			collapsed.some((line) => line.includes("click to show more")),
			"collapsed card keeps the show-more hint",
		);
	} finally {
		await boot.shutdown();
	}
});

test("public renderer: compact 与 off 模式的解析口径", async () => {
	const boot = await bootPublic();
	const previous = config;
	try {
		setConfig(normalizeConfig({ ...previous, mode: "compact" }));
		assert.equal(
			boot.definition("read").renderShell,
			"self",
			"compact still uses the definition renderer",
		);
		setConfig(normalizeConfig({ ...previous, mode: "off" }));
		const native = boot.definition("read");
		assert.equal(native.renderShell, undefined, "off falls back to the native renderer");
	} finally {
		setConfig(previous);
		await boot.shutdown();
	}
});
