import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";

import {
	type CompactThinkingConfig,
	clearThinkingPreviewCache,
	extractProviderThinkingTitles,
	installCompactThinking,
	splitThinkingChunkBuffer,
	summarizeThinkingChunk,
	ThinkingPreviewBlock,
	thinkingDocumentBodyCacheSize,
	thinkingExpandedMarkdownCacheChars,
	thinkingExpandedMarkdownCacheSize,
	thinkingSectionMarkdownCacheSize,
	thinkingSpinnerGlyph,
} from "../extensions/feature/compact-thinking.ts";
import { ThinkingDocumentBuilder } from "../extensions/feature/thinking-document.ts";
import { animateCompactThinkingText } from "../extensions/renderer/compact-mode.ts";
import { PATCH_NAME_KEY, PROTOTYPE_ORIGINAL_KEY } from "../extensions/utils/patch-keys.ts";

const config: CompactThinkingConfig = {
	useSummaryTitlesAsThinkingTitle: false,
	previewLines: 0,
	completedPreviewLines: null,
	animationIntervalMs: 30,
	thinkingExpandedMaxLines: 200,
};

test("thinking preview animates its heading without rebuilding the content tree", () => {
	let frame = 0;
	const block = new ThinkingPreviewBlock(
		"Thinking",
		"body",
		0,
		1,
		(text) => text,
		undefined,
		0,
		true,
		undefined,
		undefined,
		undefined,
		false,
		() => `Thinking ${frame}`,
	);
	const first = block.render(40);
	frame = 1;
	const second = block.render(40);
	assert.notDeepEqual(first, second, "heading provider is evaluated on every render");
	assert.match(second.join("\n"), /Thinking 1/);
});

test("collapsed thinking previews memoize complete output until invalidated", () => {
	const originalConfig = { ...config };
	const { pi } = runtime();
	const controller = installCompactThinking(pi, { ...originalConfig });
	controller.updateConfig({ ...originalConfig, previewLines: 1 });
	clearThinkingPreviewCache();
	try {
		const preview = new ThinkingPreviewBlock(
			"Thought",
			"alpha beta gamma delta epsilon zeta eta theta",
			0,
			1,
			(text) => text,
			undefined,
			0,
			false,
		);
		const first = preview.render(12);
		assert.ok(
			first.some((line) => line.includes("more")),
			"composed output includes its hint",
		);
		assert.strictEqual(preview.render(12), first, "same state reuses complete output");

		assert.notStrictEqual(preview.render(16), first, "width changes recompute output");
		const beforeConfigChange = preview.render(16);
		controller.updateConfig({ ...originalConfig, previewLines: 2 });
		assert.notStrictEqual(
			preview.render(16),
			beforeConfigChange,
			"preview-line changes recompute output",
		);

		const beforeHover = preview.render(16);
		preview.setHintHovered(true);
		assert.notStrictEqual(preview.render(16), beforeHover, "hover changes recompute output");

		const beforeInvalidation = preview.render(16);
		preview.invalidate();
		assert.notStrictEqual(preview.render(16), beforeInvalidation, "invalidation clears memo");
	} finally {
		controller.updateConfig(originalConfig);
		clearThinkingPreviewCache();
	}
});

test("completed blocks follow completedPreviewLines while active blocks keep previewLines", () => {
	const originalConfig = { ...config };
	const { pi } = runtime();
	const controller = installCompactThinking(pi, {
		...originalConfig,
		previewLines: 3,
		completedPreviewLines: 0,
	});
	controller.updateConfig({ ...originalConfig, previewLines: 3, completedPreviewLines: 0 });
	clearThinkingPreviewCache();
	try {
		const body = Array.from({ length: 8 }, (_, i) => `line-${i}`).join("\n");
		const active = new ThinkingPreviewBlock(
			"Thinking...",
			body,
			0,
			1,
			(text) => text,
			undefined,
			0,
			true,
		);
		assert.equal(
			active.render(40).filter((line) => /line-\d/.test(line)).length,
			3,
			"active block keeps its previewLines body",
		);

		const completed = new ThinkingPreviewBlock(
			"Thought for 1s",
			body,
			0,
			2,
			(text) => text,
			undefined,
			0,
			false,
		);
		assert.ok(
			!completed.render(40).some((line) => /line-\d/.test(line)),
			"completedPreviewLines 0 hides the completed body",
		);

		controller.updateConfig({ ...originalConfig, previewLines: 3, completedPreviewLines: 1 });
		const restyled = completed.render(40).filter((line) => /line-\d/.test(line));
		assert.equal(restyled.length, 1, "completedPreviewLines change restyles completed blocks");
	} finally {
		controller.updateConfig({ ...originalConfig, completedPreviewLines: null });
		clearThinkingPreviewCache();
	}
});

test("thinking 展开态按消息时间戳与 run 序号记，换实例后仍生效", () => {
	const originalConfig = { ...config };
	const { pi } = runtime();
	const controller = installCompactThinking(pi, { ...originalConfig, previewLines: 1 });
	clearThinkingPreviewCache();
	try {
		const body = "alpha beta gamma delta epsilon";
		// 同一个 run 的两个实例：内容重建会换掉实例，旧实例还留在布局里
		const stale = new ThinkingPreviewBlock(
			"Thought",
			body,
			0,
			7,
			(text) => text,
			undefined,
			0,
			false,
		);
		const live = new ThinkingPreviewBlock(
			"Thought",
			body,
			0,
			7,
			(text) => text,
			undefined,
			0,
			false,
		);
		const nextRun = new ThinkingPreviewBlock(
			"Thought",
			body,
			0,
			7,
			(text) => text,
			undefined,
			1,
			false,
		);
		assert.equal(live.expanded, false, "默认收起");
		assert.equal(
			live.render(40).some((line) => line.includes("alpha")),
			false,
		);

		stale.setExpanded(true);
		assert.equal(live.expanded, true, "同一 run 的新实例跟着展开");
		assert.ok(
			live.render(40).some((line) => line.includes("alpha")),
			"新实例渲染展开后的正文",
		);
		assert.equal(nextRun.expanded, false, "同一消息的另一段 thinking 不受影响");

		stale.setExpanded(false);
		assert.equal(live.expanded, false, "收起也按同一个键共享");
		assert.equal(
			live.render(40).some((line) => line.includes("alpha")),
			false,
		);
	} finally {
		controller.updateConfig(originalConfig);
		clearThinkingPreviewCache();
	}
});

test("summary fallback drops meta planning chatter and keeps concrete content", () => {
	const metaOnly = [
		"The user asks in Chinese for a three-point analysis.",
		"They want a conceptual answer about TUI summaries.",
		"Need plain text, Chinese, three concise points.",
		"Keep to three points, short.",
		"Maybe also mention user trust and cognitive load.",
	].join(" ");
	assert.equal(summarizeThinkingChunk(metaOnly), undefined, "meta-only reasoning stays silent");
	for (const line of [
		"1: two sentences. Yes.",
		'That would be extra text but not a "point".',
		"Write framing: 1MB reasoning ≈ 250k–500k tokens(中文约 50万–100万字符), 全量窗口不可行。",
		'One nuance: "摘要列表" might mean a UI list of summaries. I\'ll frame accordingly.',
		"Avoid over-length. Each point two sentences, fairly rich.",
		"The requirement is each point two sentences; extra framing is okay but might be seen as verbose.",
		'"详细分析" so reasonably detailed.',
		"Keep concise but detailed",
	]) {
		assert.equal(summarizeThinkingChunk(line), undefined, line);
	}
	assert.match(
		summarizeThinkingChunk("Avoid O(n²) string concatenation; use rope/gap buffer.") ?? "",
		/O\(n²\)/,
		"concrete engineering notes survive the meta filter",
	);
	assert.match(
		summarizeThinkingChunk("Keep response latency under 300ms with a bounded queue.") ?? "",
		/response latency/,
	);
	assert.match(
		summarizeThinkingChunk("Use a JSON schema for structured output format.") ?? "",
		/JSON schema/,
	);

	const mixed = [
		"The user asks for a design analysis.",
		"Need plain text and three points.",
		"Incremental parsing / streaming protocol — event-based parsing, don't wait for full text; chunk boundaries.",
		"Sliding window / hierarchical summarization — avoid re-summarizing 1MB; merge summaries incrementally.",
	].join(" ");
	const summary = summarizeThinkingChunk(mixed);
	assert.ok(summary, "concrete list item should survive the meta filter");
	assert.match(summary, /Incremental parsing|Sliding window/);
	assert.doesNotMatch(summary, /The user asks|Need plain text/);
});

test("summary fallback strips ANSI and truncates at a readable boundary", () => {
	const long =
		"Incremental parsing keeps the stream chunked and avoids re-rendering the entire virtual list on every token; cache by content hash and invalidate on terminal resize.";
	const summary = summarizeThinkingChunk(long);
	assert.ok(summary);
	assert.ok(!summary.includes("\u001b"), "summary must not contain pi-tui reset codes");
	assert.ok(!summary.endsWith("(e…"), "summary should not cut a word/parenthesis in half");
	assert.ok(summary.endsWith("…"), "long summary should be visibly truncated");
	assert.equal(summarizeThinkingChunk("Formulate."), undefined);
	assert.equal(summarizeThinkingChunk("Write."), undefined);
});

test("thinking chunks split on blank lines and summaries strip filler", () => {
	const text = [
		"I need to inspect the compact-thinking patch and verify the spinner still works.",
		"",
		"Then I will add a summary line for the active thinking state.",
		"",
		"```ts",
		"const hidden = 'not a summary';",
		"```",
		"",
		"Finally I will run the full test suite.",
	].join("\n");

	assert.equal(
		summarizeThinkingChunk("I need to inspect the renderer patch chain."),
		"Inspect the renderer patch chain",
	);
	assert.equal(
		summarizeThinkingChunk("Then I will verify the spinner animation."),
		"Verify the spinner animation",
	);
	assert.equal(summarizeThinkingChunk("我需要检查渲染器补丁链。"), "检查渲染器补丁链");
	assert.equal(
		summarizeThinkingChunk(
			"Looking at the renderer, I think the issue is the spinner. I need to fix the animation loop.",
		),
		"Fix the animation loop",
		"action sentence wins over vague first sentence",
	);
	assert.deepEqual(
		extractProviderThinkingTitles(
			"**Inspecting renderer**\n\nbody text\n\n**Verifying spinner**\n\nmore body",
		),
		["Inspecting renderer", "Verifying spinner"],
	);
	assert.deepEqual(
		extractProviderThinkingTitles("I need to inspect\n\n**not a title** trailing"),
		[],
		"bold text must be a standalone line",
	);

	const partial = splitThinkingChunkBuffer(text, false);
	assert.ok(partial.closed.length >= 3, "completed sections are split out");
	assert.ok(partial.rest.includes("Finally"), "the unfinished tail stays in the buffer");
	const unfinished = splitThinkingChunkBuffer("I need to inspect the renderer", false);
	assert.equal(unfinished.closed.length, 0, "unfinished text stays open");
	assert.equal(unfinished.rest, "I need to inspect the renderer");

	const complete = splitThinkingChunkBuffer(text, true);
	const summaries = complete.closed
		.map((chunk) => summarizeThinkingChunk(chunk))
		.filter((summary): summary is string => Boolean(summary));
	assert.ok(
		summaries.some((summary) => summary.includes("Inspect the compact-thinking patch")),
		`prose summary missing: ${JSON.stringify(summaries)}`,
	);
	assert.ok(
		summaries.some((summary) => summary.includes("Add a summary line")),
		`second summary missing: ${JSON.stringify(summaries)}`,
	);
	assert.ok(
		!summaries.some((summary) => summary.includes("const hidden")),
		"fenced code must not become a summary",
	);
	assert.equal(
		new Set(summaries.map((summary) => summary.toLowerCase())).size,
		summaries.length,
		"duplicate summaries are de-duplicated",
	);
});

test("provider summary titles drive the collapsed status and full document", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-provider-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = [
		"**Inspecting renderer**",
		"",
		"I need to inspect the renderer and find why the spinner stalls.",
		"",
		"**Verifying spinner**",
		"",
		"Then I will verify the animation frame and the shimmer timing.",
		"",
		"**Running tests**",
		"",
		"Finally I will run the full test suite.",
	].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: true,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 1,
			showRawThinking: false,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
		});

		const live = new AssistantMessageComponent(msg, true) as any;
		live.updateContent(msg);
		const liveLines = renderText(live);
		assert.ok(
			liveLines.some((line) => line.includes("Thinking… · Running tests")),
			`active heading should pair status with the current section: ${JSON.stringify(liveLines)}`,
		);
		assert.ok(
			liveLines.some((line) => line.includes("Finally I will run the full test suite.")),
			`latest body line missing: ${JSON.stringify(liveLines)}`,
		);
		assert.ok(
			!liveLines.some((line) => line.startsWith("· ")),
			"document mode must not render a bullet summary list",
		);

		emit("message_end", { message: msg }, ctx);
		const done = new AssistantMessageComponent(msg, true) as any;
		done.updateContent(msg);
		const doneLines = renderText(done);
		assert.ok(
			doneLines.some((line) => line.includes("Thought · Running tests")),
			`completed status keeps the latest provider title: ${JSON.stringify(doneLines)}`,
		);
		assert.ok(
			doneLines.some((line) => line.includes("Finally I will run the full test suite.")),
			"completed collapsed block keeps one body line",
		);

		thinkingBlockOf(done).setExpanded(true);
		const expanded = renderText(done);
		for (const text of [
			"Inspecting renderer",
			"Verifying spinner",
			"Running tests",
			"I need to inspect the renderer",
			"Then I will verify the animation frame",
			"Finally I will run the full test suite.",
		]) {
			assert.ok(
				expanded.some((line) => line.includes(text)),
				`expanded document missing ${text}`,
			);
		}
		assert.ok(
			!expanded.some((line) => line.includes("**")),
			"expanded document strips provider title markers",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("document thinking collapses to the latest line and expands to full reasoning", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-live-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = [
		"I need to inspect the compact-thinking renderer and verify the spinner still works.",
		"Then I will add a summary list for the active thinking state.",
		"Next I will check the chunking logic and the idle fallback.",
		"Finally I will run the full test suite.",
	].join("\n\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 1,
			showRawThinking: false,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
		});

		const live = new AssistantMessageComponent(msg, true) as any;
		live.updateContent(msg);
		const liveLines = renderText(live);
		assert.ok(
			liveLines.some((line) => line.includes("Thinking")),
			`active heading missing: ${JSON.stringify(liveLines)}`,
		);
		assert.ok(
			liveLines.some((line) => line.includes("Finally I will run the full test suite.")),
			`latest body line missing: ${JSON.stringify(liveLines)}`,
		);
		assert.ok(
			!liveLines.some((line) => line.startsWith("· ")),
			`document mode must not render a bullet list: ${JSON.stringify(liveLines)}`,
		);
		assert.equal(
			liveLines.filter((line) => line.includes("I need to inspect")).length,
			0,
			"collapsed mode keeps only the latest body line",
		);

		emit("message_end", { message: msg }, ctx);
		const done = new AssistantMessageComponent(msg, true) as any;
		done.updateContent(msg);
		const doneLines = renderText(done);
		assert.equal(
			doneLines.filter((line) => line.includes("Finally I will run")).length,
			1,
			`collapsed block keeps the latest line: ${JSON.stringify(doneLines)}`,
		);
		assert.ok(
			!doneLines.some((line) => line.includes("summaries")),
			"no legacy summary hint in document mode",
		);

		thinkingBlockOf(done).setExpanded(true);
		const expandedLines = renderText(done);
		for (const line of body.split("\n\n")) {
			assert.ok(
				expandedLines.some((rendered) => rendered.includes(line)),
				`expanded document missing: ${line}`,
			);
		}
		assert.ok(
			!expandedLines.some((rendered) => rendered.startsWith("· ")),
			"expanded document is prose, not a bullet summary list",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("document thinking uses accent badge, text status, muted body, and a left rule", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-document-theme-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const theme = {
		fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
		italic: (text: string) => `<i>${text}</i>`,
		bold: (text: string) => `<b>${text}</b>`,
	};
	const ctx = {
		mode: "tui",
		sessionManager: { getBranch: () => [], getEntries: () => [] },
		ui: { theme, setWidget() {}, requestRender() {} },
	} as any;
	const body = [
		"**排查缓存键**",
		"",
		"失败的测试指向 memo 过的布局。",
		"",
		"**验证修复**",
		"",
		"把宽度放进缓存键。",
	].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: true,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 1,
		});
		emit("session_start", {}, ctx);
		const msg: any = {
			role: "assistant",
			timestamp: Date.now(),
			content: [{ type: "thinking", thinking: body }],
		};
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const collapsed = component.render(200).join("\n");
		assert.match(collapsed, /<accent>✻ /, "badge uses accent");
		assert.match(collapsed, /<text>Thought<\/text>/, "status uses text color");
		assert.match(collapsed, /<muted>验证修复<\/muted>/, "current section stays muted");
		assert.match(collapsed, /<muted>把宽度放进缓存键。<\/muted>/, "collapsed body uses muted");
		assert.match(collapsed, /<dim>│ <\/dim>/, "collapsed body keeps the left rule");
		assert.doesNotMatch(collapsed, /<i>/, "document mode never italicizes thinking");

		thinkingBlockOf(component).setHintHovered(true);
		const hovered = component.render(200).join("\n");
		assert.match(hovered, /<text>expand<\/text>/, "hover brightens the expand action");
		thinkingBlockOf(component).setHintHovered(false);

		thinkingBlockOf(component).setExpanded(true);
		const expanded = component.render(200).join("\n");
		assert.match(
			expanded,
			/<dim>│ <\/dim><text>排查缓存键<\/text>/,
			"section title uses text color",
		);
		assert.match(expanded, /<muted>失败的测试指向 memo 过的布局。<\/muted>/, "body uses muted");
		assert.doesNotMatch(expanded, /<i>/, "expanded document does not italicize CJK body");
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("document thinking collapses to the header only when the summary limit is 0", () => {
	const { pi } = runtime();
	const controller = installCompactThinking(pi, {
		...config,
		thinkingLiveSummary: true,
		thinkingSummaryLimit: 0,
	});
	controller.updateConfig({ ...config, thinkingSummaryLimit: 0 });
	clearThinkingPreviewCache();
	const doc = new ThinkingDocumentBuilder().update(
		[
			"**排查缓存键**",
			"",
			"失败的测试指向 memo 过的布局。",
			"",
			"**验证修复**",
			"",
			"把宽度放进缓存键。",
		].join("\n"),
	);
	const block = new ThinkingPreviewBlock(
		"✻ Thought",
		doc.raw,
		0,
		1,
		(text) => text,
		undefined,
		0,
		false,
		undefined,
		undefined,
		undefined,
		false,
		undefined,
		doc,
	);
	try {
		const collapsed = block.render(80).join("\n");
		assert.match(collapsed, /✻ Thought/);
		assert.doesNotMatch(collapsed, /排查缓存键/);
		assert.doesNotMatch(collapsed, /│/);

		block.setExpanded(true);
		const expanded = block.render(80).join("\n");
		assert.match(expanded, /排查缓存键/);
		assert.match(expanded, /把宽度放进缓存键。/);
		assert.match(expanded, /│/);
	} finally {
		block.setExpanded(false);
		clearThinkingPreviewCache();
	}
});

test("document thinking caps expanded output with an optional tail window", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-document-tail-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = Array.from({ length: 12 }, (_, index) => `line-${index}`).join("\n\n");
	try {
		const controller = installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 1,
			thinkingDocumentMaxLines: 4,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		thinkingBlockOf(component).setExpanded(true);
		const capped = renderText(component);
		assert.ok(
			capped.some((line) => line.includes("earlier lines hidden")),
			`expected a tail-window hint, got: ${JSON.stringify(capped)}`,
		);
		assert.ok(
			capped.some((line) => line.endsWith("line-11")),
			"keeps the newest lines",
		);
		assert.ok(
			!capped.some((line) => line.endsWith("line-0")),
			"older lines are outside the tail window",
		);

		controller.updateConfig({
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 1,
			thinkingDocumentMaxLines: 0,
		});
		const full = renderText(component);
		assert.ok(!full.some((line) => line.includes("earlier lines hidden")));
		assert.ok(
			full.some((line) => line.endsWith("line-0")),
			"0 restores the full document",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("document body cache extends the stable prefix and rebuilds on width changes", () => {
	clearThinkingPreviewCache();
	const builder = new ThinkingDocumentBuilder();
	const timestamp = 987_654;
	const longBody = "first body check the stable prefix ".repeat(6).trim();
	const first = builder.update(
		["**One**", "", longBody, "", "**Two**", "", "second body"].join("\n"),
	);
	const blockA = new ThinkingPreviewBlock(
		"Thought",
		first.raw,
		0,
		timestamp,
		(text) => text,
		undefined,
		0,
		false,
		undefined,
		undefined,
		undefined,
		false,
		undefined,
		first,
	);
	try {
		blockA.setExpanded(true);
		blockA.render(60);
		assert.equal(thinkingDocumentBodyCacheSize(), 1);

		const second = builder.update(
			[
				"**One**",
				"",
				longBody,
				"",
				"**Two**",
				"",
				"second body",
				"",
				"**Three**",
				"",
				"third body",
			].join("\n"),
		);
		assert.strictEqual(second.sections[0], first.sections[0], "finalized section is reused");
		const blockB = new ThinkingPreviewBlock(
			"Thought",
			second.raw,
			0,
			timestamp,
			(text) => text,
			undefined,
			0,
			false,
			undefined,
			undefined,
			undefined,
			false,
			undefined,
			second,
		);
		blockB.setExpanded(true);
		const extended = blockB.render(60).join("\n");
		assert.match(extended, /first body/);
		assert.match(extended, /second body/);
		assert.match(extended, /third body/);
		assert.equal(thinkingDocumentBodyCacheSize(), 1, "one cache entry per run");

		const narrower = blockB.render(40).join("\n");
		assert.match(narrower, /first body/);
		assert.match(narrower, /second body/);
		assert.match(narrower, /third body/);
		assert.ok(
			narrower.split("\n").length > extended.split("\n").length,
			"narrower width re-wraps the whole document",
		);
	} finally {
		blockA.setExpanded(false);
		clearThinkingPreviewCache();
	}
	assert.equal(thinkingDocumentBodyCacheSize(), 0);
});

test("document thinking supports more than one collapsed body line", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-document-lines-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = ["第一行。", "第二行。", "第三行。"].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 2,
		});
		emit("session_start", {}, ctx);
		const msg: any = {
			role: "assistant",
			timestamp: Date.now(),
			content: [{ type: "thinking", thinking: body }],
		};
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const lines = renderText(component);
		assert.ok(lines.some((line) => line.includes("第二行。")));
		assert.ok(lines.some((line) => line.includes("第三行。")));
		assert.ok(!lines.some((line) => line.includes("第一行。")), "keeps only the tail window");
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("legacy expanded markdown cache respects its character budget", () => {
	clearThinkingPreviewCache();
	const markdownTheme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => text,
		italic: (text: string) => text,
		underline: (text: string) => text,
		code: (text: string) => text,
		codeBlock: (text: string) => text,
		codeBlockBorder: (text: string) => text,
		codeBlockIndent: "  ",
		heading: (text: string) => text,
		hr: (text: string) => text,
		link: (text: string) => text,
		linkUrl: (text: string) => text,
		listBullet: (text: string) => text,
		quote: (text: string) => text,
		quoteBorder: (text: string) => text,
		strikethrough: (text: string) => text,
	};
	const text = "x".repeat(50_000);
	for (let index = 0; index < 100; index++) {
		const block = new ThinkingPreviewBlock(
			"Thought",
			text,
			0,
			500_000 + index,
			(t) => t,
			undefined,
			0,
			false,
			markdownTheme as any,
		);
		block.setExpanded(true);
		block.render(80);
	}
	assert.ok(thinkingExpandedMarkdownCacheSize() <= 32);
	assert.ok(
		thinkingExpandedMarkdownCacheChars() <= 4 * 1024 * 1024 + 60_000,
		`cache chars stay near the 4 MiB budget, got ${thinkingExpandedMarkdownCacheChars()}`,
	);
	clearThinkingPreviewCache();
});

test("compact summary reuses compact-thinking's sweep animation", () => {
	const theme = {
		fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
		italic: (text: string) => `<i>${text}</i>`,
		bold: (text: string) => `<b>${text}</b>`,
	} as any;
	const first = animateCompactThinkingText("Thinking...", theme, 0);
	const second = animateCompactThinkingText("Thinking...", theme, 1);
	assert.notEqual(first, second);
	assert.equal(first.replace(/<[^>]+>/g, ""), "Thinking...");
	assert.equal(second.replace(/<[^>]+>/g, ""), "Thinking...");
});

test("active thinking uses OpenCode's braille snake spinner", () => {
	// 10 braille frames at 90ms; the working spinner below keeps its own star glyph.
	assert.equal(thinkingSpinnerGlyph(0), "⠋");
	assert.equal(thinkingSpinnerGlyph(89), "⠋");
	assert.equal(thinkingSpinnerGlyph(90), "⠙");
	assert.equal(thinkingSpinnerGlyph(180), "⠹");
	assert.equal(thinkingSpinnerGlyph(270), "⠸");
	assert.equal(thinkingSpinnerGlyph(360), "⠼");
	assert.equal(thinkingSpinnerGlyph(450), "⠴");
	assert.equal(thinkingSpinnerGlyph(540), "⠦");
	assert.equal(thinkingSpinnerGlyph(630), "⠧");
	assert.equal(thinkingSpinnerGlyph(720), "⠇");
	assert.equal(thinkingSpinnerGlyph(810), "⠏");
	// Wraps cleanly back to the first frame.
	assert.equal(thinkingSpinnerGlyph(900), "⠋");
	assert.equal(thinkingSpinnerGlyph(-5), "⠋");
});

function runtime() {
	const handlers = new Map<string, Function[]>();
	return {
		handlers,
		pi: {
			on(name: string, handler: Function) {
				const list = handlers.get(name) ?? [];
				list.push(handler);
				handlers.set(name, list);
			},
			appendEntry() {},
		} as any,
		emit(name: string, event: any = {}, ctx: any = {}) {
			for (const handler of handlers.get(name) ?? []) handler(event, ctx);
		},
	};
}

const tuiCtx = {
	mode: "tui",
	sessionManager: { getBranch: () => [], getEntries: () => [] },
	ui: { theme: {}, setWidget() {}, requestRender() {} },
};

const headlessCtx = {
	mode: "print",
	hasUI: false,
	sessionManager: { getBranch: () => [], getEntries: () => [] },
	ui: { theme: {}, setWidget() {}, requestRender() {} },
};

test("compact thinking patches the runtime component with ccstyle config", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	const { emit, pi } = runtime();
	process.env.PI_CODING_AGENT_DIR = dir;
	const original = AssistantMessageComponent.prototype.updateContent;
	try {
		installCompactThinking(pi, config);
		// Lazy: prototype stays original until a TUI session starts.
		assert.equal(AssistantMessageComponent.prototype.updateContent, original);
		emit("session_start", {}, tuiCtx);
		assert.notEqual(AssistantMessageComponent.prototype.updateContent, original);
		assert.equal(
			existsSync(join(dir, "compact-thinking.json")),
			false,
			"activate must not leave compact-thinking.json behind",
		);
	} finally {
		emit("session_shutdown", {}, tuiCtx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reload keeps the replacement compact-thinking prototype patch", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-reload-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const original = AssistantMessageComponent.prototype.updateContent;
	const first = runtime();
	const second = runtime();
	try {
		installCompactThinking(first.pi, config);
		first.emit("session_start", {}, tuiCtx);
		const firstPatch = AssistantMessageComponent.prototype.updateContent;

		installCompactThinking(second.pi, config);
		second.emit("session_start", {}, tuiCtx);
		const replacementPatch = AssistantMessageComponent.prototype.updateContent;
		assert.notEqual(replacementPatch, firstPatch);
		first.emit("session_shutdown", {}, tuiCtx);
		assert.equal(AssistantMessageComponent.prototype.updateContent, replacementPatch);

		second.emit("session_shutdown", {}, tuiCtx);
		assert.equal(AssistantMessageComponent.prototype.updateContent, original);
	} finally {
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("完整 shutdown 后 updateContent 不留 compact-thinking 包装器（/reload 泄漏回归）", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-unwrap-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const original = AssistantMessageComponent.prototype.updateContent;
	const { emit, pi } = runtime();
	try {
		const controller = installCompactThinking(pi, config);
		emit("session_start", {}, tuiCtx);
		const thinkingPatch = AssistantMessageComponent.prototype.updateContent;
		assert.notEqual(thinkingPatch, original);

		// 模拟渲染层在 compact-thinking 之外再包一层（与生产链一致）。
		const outer: any = function (this: any, message: any, streaming?: boolean) {
			return (thinkingPatch as any).call(this, message, streaming);
		};
		(outer as any)[PATCH_NAME_KEY] = "stream-throttle";
		(outer as any)[PROTOTYPE_ORIGINAL_KEY] = thinkingPatch;
		AssistantMessageComponent.prototype.updateContent = outer;

		// compact-thinking 的 shutdown 在外层还在时摘不掉自己（它只看链顶）。
		emit("session_shutdown", { reason: "reload" }, tuiCtx);
		assert.equal(AssistantMessageComponent.prototype.updateContent, outer);
		// 渲染层按序拆掉自己的包装器后，链顶回到 compact-thinking 包装器。
		AssistantMessageComponent.prototype.updateContent = thinkingPatch;
		const { unwrapCompactThinkingPrototype } = await import("../extensions/renderer/index.ts");
		unwrapCompactThinkingPrototype();
		assert.equal(
			AssistantMessageComponent.prototype.updateContent,
			original,
			"拆完本层包装后应把 compact-thinking 包装器一并摘掉",
		);
		void controller;
	} finally {
		AssistantMessageComponent.prototype.updateContent = original;
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("headless subagent runtime does not steal the parent thinking patch", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-isolate-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const original = AssistantMessageComponent.prototype.updateContent;
	const parent = runtime();
	const nested = runtime();
	try {
		installCompactThinking(parent.pi, config);
		parent.emit("session_start", {}, tuiCtx);
		const parentPatch = AssistantMessageComponent.prototype.updateContent;
		assert.notEqual(parentPatch, original);

		installCompactThinking(nested.pi, config);
		nested.emit("session_start", {}, headlessCtx);
		assert.equal(
			AssistantMessageComponent.prototype.updateContent,
			parentPatch,
			"headless install must not replace the parent prototype patch",
		);

		nested.emit("session_shutdown", {}, headlessCtx);
		assert.equal(
			AssistantMessageComponent.prototype.updateContent,
			parentPatch,
			"headless shutdown must not tear down the parent patch",
		);
	} finally {
		parent.emit("session_shutdown", {}, tuiCtx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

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

function thinkingMessage(timestamp: number, withAgent = true) {
	return {
		role: "assistant",
		timestamp,
		content: [
			{
				type: "thinking",
				thinking: "plan",
				thinkingSignature: { kind: "agent_summary", title: "Plan", body: "..." },
			},
			...(withAgent ? [{ type: "toolCall", name: "Agent", arguments: {} }] : []),
		],
	} as unknown as AssistantMessage;
}

function themeCtx(sessionManager: any = { getBranch: () => [], getEntries: () => [] }) {
	return {
		mode: "tui",
		sessionManager,
		ui: {
			theme: { fg: (_c: string, t: string) => t, italic: (t: string) => t, bold: (t: string) => t },
			setWidget() {},
			requestRender() {},
		},
	};
}

test("text_start rebuilds live thinking with completed preview lines", () => {
	initTheme("dark");
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const controller = installCompactThinking(pi, {
		...config,
		previewLines: 3,
		completedPreviewLines: 0,
	});
	try {
		emit("session_start", {}, ctx);
		const message = previewMessage(Array.from({ length: 8 }, (_, i) => `line-${i}`).join("\n"));
		const component = new AssistantMessageComponent(message, true);
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		const activeBlock = thinkingBlockOf(component);
		assert.equal(renderText(component).filter((line) => /^line-\d+$/.test(line)).length, 3);

		// No manual updateContent here: finishThinking must rebuild this same component.
		message.content.push({ type: "text", text: "" });
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "text_start", contentIndex: 1 },
		});
		assert.notStrictEqual(thinkingBlockOf(component), activeBlock);
		const completed = renderText(component);
		assert.equal(completed.filter((line) => /^line-\d+$/.test(line)).length, 0);
		// 本地亚秒思考不缀时长：标题可能是 "Thought" 或 "Thought for Ns"。
		assert.match(completed.join("\n"), /Thought(?: for .+)? · click to show more/);
		thinkingBlockOf(component).setExpanded(true);
		assert.equal(renderText(component).filter((line) => /^line-\d+$/.test(line)).length, 8);
	} finally {
		emit("session_shutdown", {}, ctx);
		controller.updateConfig({ ...config });
	}
});

test("a later thinking run does not reactivate completed previews in the same message", () => {
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const controller = installCompactThinking(pi, {
		...config,
		previewLines: 3,
		completedPreviewLines: 0,
	});
	try {
		emit("session_start", {}, ctx);
		const message = previewMessage("first-run-body");
		const component = new AssistantMessageComponent(message, true);
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		message.content.push({ type: "text", text: "between runs" });
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "text_start", contentIndex: 1 },
		});
		message.content.push({ type: "thinking", thinking: "second-run-body" });
		component.updateContent(message, true);
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 2 },
		});
		const lines = renderText(component).join("\n");
		assert.doesNotMatch(lines, /first-run-body/);
		assert.match(lines, /second-run-body/);
		assert.match(lines, /Thought/);
	} finally {
		emit("session_shutdown", {}, ctx);
		controller.updateConfig({ ...config });
	}
});

test("session tree restores durations from all entries so old messages keep Thought for", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-restore-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const durationEntry: any = {
		type: "custom",
		customType: "compact-thinking-duration",
		data: { messageTimestamp: 0, contentIndex: 0, durationMs: 1234 },
	};
	const sessionManager = {
		// getBranch mirrors the leaf path after compaction: it no longer contains
		// the finished message's duration entry. getEntries still has it.
		getBranch: () => [] as any[],
		getEntries: () => [durationEntry],
	};
	const uiCtx = themeCtx(sessionManager);
	try {
		installCompactThinking(pi, config);
		emit("session_start", {}, uiCtx);

		const oldTs = Date.now() - 60_000;
		durationEntry.data.messageTimestamp = oldTs;
		const msg = thinkingMessage(oldTs, false);
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
		});
		await new Promise((resolve) => setTimeout(resolve, 60));
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1 },
		});

		// compaction: session_tree with a leaf path that no longer includes the message
		emit("session_tree", {}, uiCtx);

		// scrolling back re-renders the old message in a fresh component
		const old = new AssistantMessageComponent(msg, true);
		old.updateContent(msg);
		const lines = renderText(old);
		assert.ok(
			lines.some((line) => line.startsWith("✻ Thought for")),
			`old message keeps its duration after compaction, got: ${lines[0]}`,
		);
		assert.ok(!lines.some((line) => line.includes("Thinking...")), "no bare Thinking... fallback");
	} finally {
		emit("session_shutdown", {}, uiCtx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("compact summary keeps the shared animation alive until the next assistant message", async () => {
	const { emit, pi } = runtime();
	const uiCtx = themeCtx();
	const controller = installCompactThinking(pi, config);
	try {
		emit("session_start", {}, uiCtx);
		const message = {
			...thinkingMessage(Date.now(), false),
			content: [
				{ type: "thinking", thinking: "plan" },
				{ type: "toolCall", name: "bash", args: {} },
			],
		};
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		controller.setCompactSummaryActive?.(true);
		emit("message_update", {
			message,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1 },
		});
		assert.equal(controller.isMessageThinkingActive?.(message.timestamp), false);
		const runningFrame = controller.getThinkingAnimationFrame?.() ?? 0;
		await new Promise((resolve) => setTimeout(resolve, 70));
		assert.ok((controller.getThinkingAnimationFrame?.() ?? 0) > runningFrame);

		controller.setCompactSummaryActive?.(false);
		const stoppedFrame = controller.getThinkingAnimationFrame?.() ?? 0;
		await new Promise((resolve) => setTimeout(resolve, 70));
		assert.equal(controller.getThinkingAnimationFrame?.(), stoppedFrame);
	} finally {
		emit("session_shutdown", {}, uiCtx);
	}
});

test("Agent tool execution keeps the thinking animation until the next boundary", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-agent-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const uiCtx = themeCtx();
	try {
		const controller = installCompactThinking(pi, config);
		emit("session_start", {}, uiCtx);

		const ts = Date.now();
		const msg = thinkingMessage(ts, true); // thinking + Agent toolCall
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
		});
		await new Promise((resolve) => setTimeout(resolve, 60));
		assert.equal(controller.isMessageThinkingActive?.(ts), true);
		assert.ok(
			(controller.getThinkingAnimationFrame?.() ?? 0) > 0,
			"animation frame follows compact-thinking's configured timer",
		);
		assert.ok(
			(controller.getMessageThinkingDurationMs?.(ts) ?? 0) > 0,
			"active thinking exposes compact-thinking's live elapsed duration",
		);
		// toolcall_start carries the Agent toolCall: animation must survive
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1 },
		});

		// Real agent-loop order: message_end, then tool_execution_start(Agent).
		emit("message_end", { message: msg }, uiCtx);
		emit("tool_execution_start", { toolName: "Agent", toolCallId: "c1", args: {} }, uiCtx);

		// Nested headless runtime must not kill the ticker mid-run.
		const nested = runtime();
		installCompactThinking(nested.pi, config);
		nested.emit("session_start", {}, headlessCtx);

		const midAgent = new AssistantMessageComponent(msg, true);
		midAgent.updateContent(msg);
		const midLines = renderText(midAgent);
		assert.ok(
			midLines.some((line) => line.includes("Thinking")),
			`during Agent execution the thinking ticker stays active, got: ${midLines[0]}`,
		);
		assert.ok(
			!midLines.some((line) => line.includes("Thought for")),
			"not finalized while the subagent runs",
		);

		// tool_execution_end(Agent): finalize once the subagent returns
		emit(
			"tool_execution_end",
			{ toolName: "Agent", toolCallId: "c1", result: {}, isError: false },
			uiCtx,
		);
		assert.equal(controller.isMessageThinkingActive?.(ts), false);
		assert.ok(
			(controller.getMessageThinkingDurationMs?.(ts) ?? 0) > 0,
			"completed thinking exposes its final duration",
		);
		const after = new AssistantMessageComponent(msg, true);
		after.updateContent(msg);
		const afterLines = renderText(after);
		assert.ok(
			afterLines.some((line) => line.startsWith("✻ Thought")),
			`finalized once the subagent ends, got: ${afterLines[0]}`,
		);
		assert.ok(
			!afterLines.some((line) => line.includes("Thinking")),
			"no loading label after finalize",
		);

		nested.emit("session_shutdown", {}, headlessCtx);
	} finally {
		emit("session_shutdown", {}, uiCtx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reload/resume rebuild: mounted-tree scan re-renders rebuilt components", async () => {
	initTheme("dark");
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-rescan-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { Container } = await import("@earendil-works/pi-tui");
	const parent = new Container() as any;
	const tui = {
		mode: "regular",
		getMountedRoots: () => [parent],
		requestRender() {},
	};
	const entries: any[] = [];
	const sessionManager = { getBranch: () => entries, getEntries: () => entries };
	const ctx = {
		mode: "tui",
		sessionManager,
		ui: {
			theme: { fg: (_c: string, t: string) => t, italic: (t: string) => t },
			setWidget(_key: string, factory: any) {
				if (typeof factory === "function") factory(tui);
			},
			requestRender() {},
		},
	} as any;
	const first = runtime();
	first.pi.appendEntry = (_type: string, data: unknown) =>
		entries.push({ type: "custom", customType: "compact-thinking-duration", data });
	try {
		installCompactThinking(first.pi, config);
		first.emit("session_start", {}, ctx);

		// live run: thinking then toolcall records the duration entry
		const ts = Date.now();
		const msg = thinkingMessage(ts, false);
		first.emit(
			"message_update",
			{ message: msg, assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
			ctx,
		);
		await new Promise((resolve) => setTimeout(resolve, 30));
		first.emit(
			"message_update",
			{ message: msg, assistantMessageEvent: { type: "toolcall_start", contentIndex: 1 } },
			ctx,
		);
		// Promote the recorded duration above the display threshold deterministically
		// (sub-second runs show no duration suffix by design).
		entries.push({
			type: "custom",
			customType: "compact-thinking-duration",
			data: { messageTimestamp: ts, contentIndex: 0, durationMs: 5000 },
		});
		first.emit("session_tree", {}, ctx);

		first.emit("session_shutdown", { reason: "reload" }, ctx);

		// pi rebuildChatFromMessages: fresh components with the restored ORIGINAL prototype
		parent.clear();
		const rebuilt = new AssistantMessageComponent(msg, true) as any;
		parent.addChild(rebuilt);
		assert.ok(
			renderText(rebuilt).some((line) => line.startsWith("Thinking...")),
			"native rebuild shows the bare Thinking... label",
		);

		// new extension instance: session_start scans the mounted tree and re-renders
		const second = runtime();
		installCompactThinking(second.pi, config);
		second.emit("session_start", { reason: "reload" }, ctx);
		const lines = renderText(rebuilt);
		assert.ok(
			lines.some((line) => line.startsWith("✻ Thought for")),
			`rebuilt component recovers its duration, got: ${JSON.stringify(lines)}`,
		);
		assert.ok(
			!lines.some((line) => line.includes("Thinking...")),
			`no bare Thinking... fallback after reload, got: ${JSON.stringify(lines)}`,
		);

		second.emit("session_shutdown", {}, ctx);
	} finally {
		first.emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("completed run without duration never falls back to the loading label", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-fallback-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = {
		mode: "tui",
		sessionManager: { getBranch: () => [], getEntries: () => [] },
		ui: {
			theme: { fg: (_c: string, t: string) => t, italic: (t: string) => t },
			setWidget(_key: string, factory: any) {
				if (typeof factory === "function") factory({ requestRender() {} });
			},
			requestRender() {},
		},
	} as any;
	try {
		installCompactThinking(pi, { ...config, useSummaryTitlesAsThinkingTitle: true });
		emit("session_start", {}, ctx);
		// completed run with no duration entry: summary title preferred, then "Thought"
		const withSummary = {
			...thinkingMessage(Date.now(), false),
			api: "openai-responses",
			content: [
				{
					type: "thinking",
					thinking: "**Plan**\n\nFirst do A",
					thinkingSignature: {
						type: "reasoning",
						summary: [{ type: "summary_text", text: "**Plan**\n\nFirst do A" }],
					},
				},
				{ type: "toolCall", name: "bash", args: {}, id: "c1" },
			],
		} as any;
		const component = new AssistantMessageComponent(withSummary, true) as any;
		component.updateContent(withSummary);
		const withSummaryLines = renderText(component);
		assert.ok(
			withSummaryLines.some((line) => line.includes("Plan")),
			`summary title shown for completed run, got: ${JSON.stringify(withSummaryLines)}`,
		);
		assert.ok(
			!withSummaryLines.some((line) => line.includes("Thinking...")),
			"no loading label for a completed run",
		);

		const plain = thinkingMessage(Date.now(), false);
		const plainComponent = new AssistantMessageComponent(plain, true) as any;
		plainComponent.updateContent(plain);
		const plainLines = renderText(plainComponent);
		assert.ok(
			plainLines.some((line) => line.includes("Thought")),
			`neutral fallback for run without title or duration, got: ${JSON.stringify(plainLines)}`,
		);
		assert.ok(
			!plainLines.some((line) => line.includes("Thinking...")),
			"no loading label fallback",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

function previewMessage(thinking: string) {
	return {
		role: "assistant",
		timestamp: Date.now(),
		content: [{ type: "thinking", thinking }],
	} as unknown as AssistantMessage;
}

test("thinking preview counts wrapped hidden lines and does not restyle from cache", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-preview-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const theme = {
		fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
		italic: (text: string) => text,
		bold: (text: string) => text,
	};
	const ctx = {
		mode: "tui",
		sessionManager: { getBranch: () => [], getEntries: () => [] },
		ui: {
			theme,
			setWidget() {},
			requestRender() {},
		},
	} as any;
	const width = 80;
	const previewLines = 3;
	const body = "x".repeat(4000);
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);

		const msg = previewMessage(body);
		const first = new AssistantMessageComponent(msg, true) as any;
		first.updateContent(msg);
		const firstLines = first.render(width) as string[];
		const firstPlain = firstLines.map((line: string) => line.trim()).filter(Boolean);
		const hint = firstPlain.find((line: string) => /Thought/.test(line) && /more lines/.test(line));
		assert.ok(hint, `expected hidden-line hint after Thought, got: ${JSON.stringify(firstPlain)}`);
		assert.match(hint, /<dim> · \d+ more lines/);
		const bodyToken = "dim";
		assert.ok(
			!firstPlain.some(
				(line: string) => new RegExp(`^<${bodyToken}>x+`).test(line) && /more line/.test(line),
			),
			"preview body must not carry the more-line hint",
		);
		const hidden = Number(/(\d+) more lines/.exec(hint)?.[1]);
		// Raw newline count of the discarded prefix is 0; wrapped count is ~width-based.
		assert.ok(
			hidden > 20,
			`hidden lines should follow wrap width, not raw newlines, got ${hidden}`,
		);
		assert.ok(
			firstPlain.filter((line: string) => new RegExp(`^<${bodyToken}>x+`).test(line)).length <=
				previewLines,
			"preview body stays capped at previewLines",
		);
		assert.ok(
			firstPlain.every((line: string) => !/^x{80,}/.test(line)),
			"full unwrapped paragraph must not leak into the preview",
		);

		theme.fg = (color: string, text: string) => `[${color}]${text}[/${color}]`;
		const second = new AssistantMessageComponent(msg, true) as any;
		second.updateContent(msg);
		const secondPlain = (second.render(width) as string[])
			.map((line: string) => line.trim())
			.filter(Boolean);
		assert.ok(
			secondPlain.some((line: string) => line.includes(`[${bodyToken}]`)),
			"theme change must restyle preview body, not reuse cached ANSI",
		);
		assert.ok(
			secondPlain.some((line: string) => /\[dim\] · \d+ more lines/.test(line)),
			"more-line hint uses the dim token after theme change",
		);
		assert.ok(
			secondPlain.every(
				(line: string) => !line.includes("<thinkingText>") && !line.includes("<dim>"),
			),
			"cached wrap must not keep the previous theme's markup",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("previewLines 0 still offers click to show more and expands the body", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-preview-zero-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = Array.from({ length: 8 }, (_, i) => `line-${i}`).join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 0,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const collapsed = renderText(component);
		assert.ok(
			collapsed.some((line) => /Thought.*click to show more/.test(line)),
			`expected click hint with no preview body, got: ${JSON.stringify(collapsed)}`,
		);
		assert.ok(
			!collapsed.some((line) => /^line-\d+$/.test(line)),
			"previewLines 0 hides the thinking body",
		);

		thinkingBlockOf(component).setExpanded(true);
		const expanded = renderText(component);
		assert.ok(!expanded.some((line) => line.includes("click to show more")));
		assert.ok(expanded.some((line) => line.includes("line-0")));
		assert.ok(expanded.some((line) => line.includes("line-7")));
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

function thinkingBlockOf(component: any): ThinkingPreviewBlock {
	const block = component.contentContainer?.children?.find(
		(child: unknown) => child instanceof ThinkingPreviewBlock,
	);
	assert.ok(block instanceof ThinkingPreviewBlock, "assistant mounts a thinking preview block");
	return block;
}

test("thinking preview expands the full body and keeps that state across updateContent", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-preview-expand-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const bgSlots: string[] = [];
	(ctx.ui.theme as any).bg = (slot: string, text: string) => {
		bgSlots.push(slot);
		return `<bg>${text}</bg>`;
	};
	const previewLines = 3;
	const body = Array.from({ length: 20 }, (_, i) => `line-${i}`).join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const collapsed = renderText(component);
		assert.ok(collapsed.some((line) => /more lines.*click to show more/.test(line)));
		assert.ok(
			collapsed.every((line) => !line.includes("<bg>")),
			"collapsed preview is not wrapped in a card",
		);
		assert.equal(
			collapsed.filter((line) => /^line-\d+$/.test(line)).length,
			previewLines,
			"collapsed body stays capped",
		);

		const block = thinkingBlockOf(component);
		block.setExpanded(true);
		const rawExpanded = component.render(120) as string[];
		assert.ok(
			rawExpanded.some((line) => line.includes("<bg>")),
			"expanded thinking is wrapped in the success card",
		);
		const expanded = renderText(component);
		assert.ok(!expanded.some((line) => line.includes("more line")));
		assert.ok(expanded.some((line) => line.includes("line-0")));
		assert.ok(expanded.some((line) => line.includes("line-19")));
		assert.ok(
			expanded.filter((line) => /line-\d+/.test(line)).length > previewLines,
			"expanded body shows more than the preview window",
		);
		assert.ok(
			bgSlots.includes("toolSuccessBg"),
			"expanded thinking card uses the success background",
		);

		component.updateContent(msg);
		assert.equal(thinkingBlockOf(component).expanded, true);
		assert.ok(renderText(component).some((line) => line.includes("line-0")));

		thinkingBlockOf(component).setExpanded(false);
		const recollapsed = renderText(component);
		assert.ok(recollapsed.some((line) => /more lines.*click to show more/.test(line)));
		assert.equal(recollapsed.filter((line) => /^line-\d+$/.test(line)).length, previewLines);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("thinking preview shows the head window, not the tail", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-preview-head-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const previewLines = 2;
	const body = Array.from({ length: 8 }, (_, i) => `line-${i}`).join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const collapsed = renderText(component);
		assert.ok(
			collapsed.some((line) => /more lines.*click to show more/.test(line)),
			`expected hidden-line hint, got: ${JSON.stringify(collapsed)}`,
		);
		const shown = collapsed.filter((line) => /^line-\d+$/.test(line));
		assert.deepEqual(
			shown,
			["line-0", "line-1"],
			`collapsed preview shows the head window, got: ${JSON.stringify(shown)}`,
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("streaming preview follows the tail, finalized preview rests on the head", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-preview-scroll-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const previewLines = 3;
	const body = Array.from({ length: 8 }, (_, i) => `line-${i}`).join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);

		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		emit("message_update", {
			message: msg,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
		});
		const live = new AssistantMessageComponent(msg, true) as any;
		live.updateContent(msg);
		const liveShown = renderText(live).filter((line: string) => /^line-\d+$/.test(line));
		assert.deepEqual(
			liveShown,
			["line-5", "line-6", "line-7"],
			`streaming preview follows the tail, got: ${JSON.stringify(liveShown)}`,
		);

		emit("message_end", { message: msg }, ctx);
		const done = new AssistantMessageComponent(msg, true) as any;
		done.updateContent(msg);
		const doneShown = renderText(done).filter((line: string) => /^line-\d+$/.test(line));
		assert.deepEqual(
			doneShown,
			["line-0", "line-1", "line-2"],
			`finalized preview rests on the head, got: ${JSON.stringify(doneShown)}`,
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("thinking polish: sub-second hides duration, noise/redacted filtered, strict titles", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-polish-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const entries: any[] = [];
	const sessionManager = { getBranch: () => entries, getEntries: () => entries };
	const ctx = { ...themeCtx(), sessionManager } as any;
	const show = (msg: any): string[] => {
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		return renderText(component);
	};
	const thinkingMsg = (timestamp: number, thinking: string) =>
		({
			role: "assistant",
			timestamp,
			content: [{ type: "thinking", thinking }],
		}) as unknown as AssistantMessage;
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: true,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		const base = Date.now();

		// 1. sub-second duration → neutral heading without suffix.
		entries.push({
			type: "custom",
			customType: "compact-thinking-duration",
			data: { messageTimestamp: base, contentIndex: 0, durationMs: 500 },
		});
		emit("session_start", {}, ctx);
		const subSecond = show(thinkingMsg(base, "plain thought"));
		assert.ok(
			subSecond.some((line) => line === "✻ Thought"),
			`sub-second run shows a bare Thought heading, got: ${JSON.stringify(subSecond)}`,
		);
		assert.ok(
			!subSecond.some((line) => line.includes("Thought for")),
			"no duration suffix below one second",
		);

		// 2. ellipsis-only noise lines never occupy the preview window.
		const denoised = show(thinkingMsg(base + 1, "line-a\n...\nline-b\n..\nline-c"));
		assert.deepEqual(
			denoised.filter((line) => line.startsWith("line-")),
			["line-a", "line-b", "line-c"],
			`noise lines filtered, got: ${JSON.stringify(denoised)}`,
		);
		assert.ok(
			!denoised.some((line) => line.includes("more lines")),
			"no hidden-line hint once noise is removed",
		);

		// 3. redacted shell → neutral heading, no body, no expand hint.
		const redacted = show(thinkingMsg(base + 2, "[REDACTED]"));
		assert.deepEqual(
			redacted,
			["✻ Thought"],
			`redacted shell stays neutral, got: ${JSON.stringify(redacted)}`,
		);

		// 4. strict title: double newline accepted…
		const strict = show(thinkingMsg(base + 3, "**Plan**\n\nFirst do A\nSecond line"));
		assert.ok(
			strict.some((line) => line === "✻ Plan"),
			`strict title shown, got: ${JSON.stringify(strict)}`,
		);
		assert.ok(
			!strict.some((line) => line.includes("**Plan**")),
			"title line does not leak into the body",
		);

		// 5. …single newline rejected as body bold.
		const loose = show(thinkingMsg(base + 4, "**Plan**\nFirst do A"));
		assert.ok(
			loose.some((line) => line === "✻ Thought"),
			`loose title falls back to Thought, got: ${JSON.stringify(loose)}`,
		);
		assert.ok(
			loose.some((line) => line.includes("**Plan**")),
			"untitled body keeps its raw first line",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("expanded thinking uses a tail window before the full body", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-tail-window-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = Array.from({ length: 20 }, (_, i) => `line-${i}`).join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 5,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const collapsed = renderText(component);
		assert.deepEqual(
			collapsed.filter((line) => /^line-\d+$/.test(line)),
			["line-0", "line-1", "line-2"],
			"collapsed shows the head window",
		);

		// First expand → tail window + top hint, not the full flood.
		const block = thinkingBlockOf(component);
		block.setExpanded(true);
		const tail = renderText(component);
		assert.ok(
			tail.some((line) => line.includes("15 earlier lines hidden")),
			`tail hint counts the hidden head, got: ${JSON.stringify(tail)}`,
		);
		assert.ok(
			tail.some((line) => line.includes("line-19")),
			"tail reaches the latest line",
		);
		assert.ok(!tail.some((line) => /^line-0$/.test(line)), "tail does not include the head");

		// Expand again → full body.
		block.setExpanded(true);
		const full = renderText(component);
		assert.ok(
			!full.some((line) => line.includes("earlier lines hidden")),
			"full view has no tail hint",
		);
		assert.ok(
			full.some((line) => line.includes("line-0")),
			"full view starts at the head",
		);
		assert.ok(
			full.some((line) => line.includes("line-19")),
			"full view reaches the tail",
		);

		// Collapse → head window again.
		block.setExpanded(false);
		const recollapsed = renderText(component);
		assert.deepEqual(
			recollapsed.filter((line) => /^line-\d+$/.test(line)),
			["line-0", "line-1", "line-2"],
			"collapse returns to the head window",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("preview skips blank lines and refills the window with content", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-preview-dense-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = ["para-a", "", "para-b", "", "", "para-c", "", "para-d"].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		const collapsed = renderText(component);
		assert.deepEqual(
			collapsed.filter((line) => line.startsWith("para-")),
			["para-a", "para-b", "para-c"],
			`blank lines never occupy the window, got: ${JSON.stringify(collapsed)}`,
		);
		assert.ok(
			collapsed.some((line) => /1 more line[^s]/.test(line)),
			`hidden count covers the remaining content row, got: ${JSON.stringify(collapsed)}`,
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("expanded thinking renders markdown structure, not raw markers", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-expanded-md-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = [
		"## Reasoning",
		"",
		"Key **insight** here",
		"",
		"- first point",
		"- second point",
		"",
		"```js",
		"const a = 1;",
		"```",
	].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: true,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		thinkingBlockOf(component).setExpanded(true);
		const expanded = renderText(component);
		assert.ok(
			expanded.some((line) => line === "Reasoning"),
			`heading normalized, got: ${JSON.stringify(expanded)}`,
		);
		assert.ok(
			!expanded.some((line) => line.includes("**")),
			`no raw bold markers, got: ${JSON.stringify(expanded)}`,
		);
		assert.ok(expanded.some((line) => line.includes("first point")));
		assert.ok(expanded.some((line) => line.includes("second point")));
		assert.ok(
			expanded.some((line) => line.includes("const a = 1")),
			`code content survives, got: ${JSON.stringify(expanded)}`,
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("document markdown caches finalized sections across re-renders", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-document-cache-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = [
		"**One**",
		"",
		"First section body.",
		"",
		"**Two**",
		"",
		"Second section body.",
	].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: true,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
			thinkingLiveSummary: true,
			thinkingSummaryLimit: 1,
		});
		emit("session_start", {}, ctx);
		const msg: any = {
			role: "assistant",
			timestamp: Date.now(),
			content: [{ type: "thinking", thinking: body }],
		};
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		thinkingBlockOf(component).setExpanded(true);
		const before = thinkingSectionMarkdownCacheSize();
		component.render(100);
		const afterFirst = thinkingSectionMarkdownCacheSize();
		assert.ok(afterFirst > before, "first expanded render caches section bodies");
		component.render(100);
		assert.equal(
			thinkingSectionMarkdownCacheSize(),
			afterFirst,
			"re-render reuses finalized section markdown",
		);
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("expanded markdown render is cached across re-renders", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-thinking-expanded-md-cache-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const { emit, pi } = runtime();
	const ctx = themeCtx();
	const body = ["# Cached", "", "Some **bold** body text here"].join("\n");
	try {
		installCompactThinking(pi, {
			useSummaryTitlesAsThinkingTitle: false,
			previewLines: 3,
			completedPreviewLines: null,
			animationIntervalMs: 30,
			thinkingExpandedMaxLines: 200,
		});
		emit("session_start", {}, ctx);
		const msg = previewMessage(body);
		const component = new AssistantMessageComponent(msg, true) as any;
		component.updateContent(msg);
		thinkingBlockOf(component).setExpanded(true);
		const before = thinkingExpandedMarkdownCacheSize();
		const first = component.render(120) as string[];
		assert.equal(
			thinkingExpandedMarkdownCacheSize(),
			before + 1,
			"first expanded render populates the markdown cache",
		);
		const second = component.render(120) as string[];
		assert.equal(
			thinkingExpandedMarkdownCacheSize(),
			before + 1,
			"second render reuses the cached markdown",
		);
		assert.deepEqual(second, first, "cached re-render is stable");
	} finally {
		emit("session_shutdown", {}, ctx);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("expanded markdown failure falls back to plain wrap without throwing", () => {
	const strip = (line: string): string =>
		line
			.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
			.replace(/\x1b\][^\x07]*\x07/g, "")
			.trim();
	// 空主题对象：Markdown 渲染必定抛错（theme.bold 不是函数），覆盖 render 内兜底。
	const block = new ThinkingPreviewBlock(
		"✻ Thought",
		"line **bold** here",
		0,
		Date.now(),
		(text) => text,
		undefined,
		0,
		false,
		{} as any,
	);
	block.setExpanded(true);
	const lines = block.render(80).map(strip).filter(Boolean);
	assert.ok(
		lines.some((line) => line.includes("line **bold** here")),
		`fallback keeps raw text, got: ${JSON.stringify(lines)}`,
	);
});
