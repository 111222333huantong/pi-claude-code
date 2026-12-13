import assert from "node:assert/strict";
import test from "node:test";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import registerRewind, {
	REWIND_TITLE,
	rewindOptions,
	runRewind,
} from "../extensions/feature/rewind/index.ts";
import { collectRewindPoints } from "../extensions/feature/rewind/points.ts";

function userEntry(id: string, parentId: string | null, content: string): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", content, timestamp: 0 },
	} as unknown as SessionEntry;
}

const branch = [userEntry("u1", "sys", "first prompt"), userEntry("u2", "u1", "second prompt")];

function makeCtx(
	choice: string | undefined,
	opts: { idle?: boolean; cancelled?: boolean; reject?: Error } = {},
) {
	const navigations: Array<{ targetId: string; options?: unknown }> = [];
	const editor: string[] = [];
	const notices: Array<{ message: string; type?: string }> = [];
	let selectCalls = 0;
	const ctx = {
		isIdle: () => opts.idle ?? true,
		waitForIdle: async () => {},
		sessionManager: { getBranch: () => branch },
		ui: {
			select: async (title: string, options: string[]) => {
				selectCalls++;
				assert.equal(title, REWIND_TITLE);
				assert.ok(options.length > 0);
				return choice;
			},
			notify: (message: string, type?: "info" | "warning" | "error") => {
				notices.push({ message, type });
			},
			setEditorText: (text: string) => {
				editor.push(text);
			},
		},
		navigateTree: async (targetId: string, options?: unknown) => {
			if (opts.reject) throw opts.reject;
			navigations.push({ targetId, options });
			return { cancelled: opts.cancelled ?? false };
		},
	} as unknown as ExtensionCommandContext;
	return { ctx, navigations, editor, notices, selectCalls: () => selectCalls };
}

test("runRewind navigates to the parent entry and prefills the prompt", async () => {
	const points = collectRewindPoints(branch);
	const label = [...rewindOptions(points).keys()].at(-1);
	assert.ok(label);
	const { ctx, navigations, editor, notices } = makeCtx(label);
	await runRewind(ctx);
	assert.deepEqual(navigations, [{ targetId: "sys", options: { summarize: false } }]);
	assert.deepEqual(editor, ["first prompt"]);
	assert.deepEqual(notices, []);
});

test("runRewind refuses while the agent is busy", async () => {
	const { ctx, navigations, notices, selectCalls } = makeCtx(undefined, { idle: false });
	await runRewind(ctx);
	assert.deepEqual(navigations, []);
	assert.equal(selectCalls(), 0);
	assert.equal(notices[0].type, "warning");
});

test("runRewind does nothing when the menu is dismissed", async () => {
	const { ctx, navigations, editor } = makeCtx(undefined);
	await runRewind(ctx);
	assert.deepEqual(navigations, []);
	assert.deepEqual(editor, []);
});

test("runRewind skips prefill when navigation is cancelled", async () => {
	const label = [...rewindOptions(collectRewindPoints(branch)).keys()][0];
	const { ctx, navigations, editor } = makeCtx(label, { cancelled: true });
	await runRewind(ctx);
	assert.equal(navigations.length, 1);
	assert.deepEqual(editor, []);
});

test("runRewind reports navigation errors instead of throwing", async () => {
	const label = [...rewindOptions(collectRewindPoints(branch)).keys()][0];
	const { ctx, editor, notices } = makeCtx(label, { reject: new Error("busy") });
	await runRewind(ctx);
	assert.deepEqual(editor, []);
	assert.equal(notices[0].type, "error");
	assert.match(notices[0].message, /busy/);
});

test("runRewind reports an empty history", async () => {
	const ctx = {
		isIdle: () => true,
		sessionManager: { getBranch: () => [] },
		ui: { notify: () => {} },
	} as unknown as ExtensionCommandContext;
	await runRewind(ctx);
});

test("registerRewind registers the /rewind command", () => {
	let name = "";
	let description = "";
	const pi = {
		on: () => {},
		registerCommand: (command: string, options: { description?: string }) => {
			name = command;
			description = options.description ?? "";
		},
	} as unknown as ExtensionAPI;
	registerRewind(pi);
	assert.equal(name, "rewind");
	assert.match(description, /conversation/i);
});
