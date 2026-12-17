import assert from "node:assert/strict";
import test from "node:test";
import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { config } from "../extensions/config/config.ts";
import { installCompactMode } from "../extensions/renderer/compact-mode.ts";
import { setHoveredToolCallId } from "../extensions/renderer/mouse/hover.ts";
import { WriteExecutionMetadataStore } from "../extensions/renderer/tool/diff/index.ts";
import {
	getMessageDisplayTheme,
	setMessageDisplayTheme,
} from "../extensions/renderer/tool/message-display.ts";
import { publicToolDefinition } from "./helpers/public-tool.ts";

initTheme("dark");

test("compact edit/write paint cache reuses lines until hover changes", () => {
	const previousMode = config.mode;
	const previousTheme = getMessageDisplayTheme();
	config.mode = "compact";
	setMessageDisplayTheme({
		fg: (_color: string, text: string) => text,
		italic: (text: string) => text,
		bold: (text: string) => text,
	});
	const store = new WriteExecutionMetadataStore();
	const compact = installCompactMode({ writeMetadata: store });
	try {
		const write = new ToolExecutionComponent(
			"write",
			"compact-paint-write",
			{ path: "a.ts", content: "x\n" },
			{},
			publicToolDefinition("write"),
			{ theme: {}, requestRender() {}, setStatus() {} } as any,
			process.cwd(),
		) as any;
		store.set("compact-paint-write", { fileExistedBeforeWrite: false });
		write.updateResult({
			content: [{ type: "text", text: "ok" }],
			isError: false,
		});
		const first = write.render(80);
		assert.equal(write.render(80), first, "unchanged compact write paint is reused");
		setHoveredToolCallId("compact-paint-write");
		assert.notEqual(write.render(80), first, "compact write hover misses the cache");
	} finally {
		setHoveredToolCallId(null);
		setMessageDisplayTheme(previousTheme);
		config.mode = previousMode;
		compact.shutdown();
	}
});
