import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	currentTurnEntryId,
	REWIND_SCOPE_TITLE,
	REWIND_SCOPES,
	REWIND_TITLE,
	rewindOptions,
	runRewind,
} from "../extensions/feature/rewind/index.ts";
import { collectRewindPoints } from "../extensions/feature/rewind/points.ts";
import type { RestoreResult, SnapshotStore } from "../extensions/feature/rewind/snapshot-git.ts";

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
const points = collectRewindPoints(branch);
const codeLabel = [...rewindOptions(points, new Set(["u2"])).keys()][0];

function storeWith(result: RestoreResult, hasCode = true): SnapshotStore {
	return {
		hasTurn: async () => hasCode,
		restoreTurn: async () => result,
	} as unknown as SnapshotStore;
}

function okRestore(): RestoreResult {
	return { turnFound: true, restored: ["src/a.ts"], deleted: [], skipped: [], errors: [] };
}

interface Handle {
	ctx: ExtensionCommandContext;
	navigations: Array<{ targetId: string; options?: unknown }>;
	editor: string[];
	notices: Array<{ message: string; type?: string }>;
	selectTitles: string[];
}

function makeCtx(choices: Array<string | undefined>, opts: { cancelled?: boolean } = {}): Handle {
	const navigations: Handle["navigations"] = [];
	const editor: string[] = [];
	const notices: Handle["notices"] = [];
	const selectTitles: string[] = [];
	const ctx = {
		cwd: "/tmp/rewind-code-test",
		isIdle: () => true,
		waitForIdle: async () => {},
		sessionManager: { getBranch: () => branch },
		ui: {
			select: async (title: string, options: string[]) => {
				selectTitles.push(title);
				assert.ok(options.length > 0);
				return choices.shift();
			},
			notify: (message: string, type?: "info" | "warning" | "error") => {
				notices.push({ message, type });
			},
			setEditorText: (text: string) => {
				editor.push(text);
			},
		},
		navigateTree: async (targetId: string, options?: unknown) => {
			navigations.push({ targetId, options });
			return { cancelled: opts.cancelled ?? false };
		},
	} as unknown as ExtensionCommandContext;
	return { ctx, navigations, editor, notices, selectTitles };
}

test("code + conversation restores first, then navigates and prefills", async () => {
	const handle = makeCtx([codeLabel, "Code + conversation"]);
	await runRewind(handle.ctx, { store: storeWith(okRestore()) });
	assert.deepEqual(handle.navigations, [{ targetId: "u1", options: { summarize: false } }]);
	assert.deepEqual(handle.editor, ["second prompt"]);
	assert.deepEqual(handle.selectTitles, [REWIND_TITLE, REWIND_SCOPE_TITLE]);
	assert.match(handle.notices[0].message, /restored 1 file/);
});

test("cancelled navigation reports that code was already restored", async () => {
	const handle = makeCtx([codeLabel, "Code + conversation"], { cancelled: true });
	await runRewind(handle.ctx, { store: storeWith(okRestore()) });
	assert.deepEqual(handle.editor, []);
	assert.equal(handle.notices[0].type, "warning");
	assert.match(handle.notices[0].message, /Code restored/);
});

test("code only restores without touching the conversation", async () => {
	const handle = makeCtx([codeLabel, "Code only"]);
	await runRewind(handle.ctx, { store: storeWith(okRestore()) });
	assert.deepEqual(handle.navigations, []);
	assert.deepEqual(handle.editor, []);
	assert.match(handle.notices[0].message, /restored 1 file/);
});

test("re-summarize navigates with summarize=true and leaves the editor alone", async () => {
	const handle = makeCtx([codeLabel, "Re-summarize from here"]);
	await runRewind(handle.ctx, { store: storeWith(okRestore()) });
	assert.deepEqual(handle.navigations, [{ targetId: "u1", options: { summarize: true } }]);
	assert.deepEqual(handle.editor, []);
});

test("a total restore failure keeps the conversation untouched", async () => {
	const failed: RestoreResult = {
		turnFound: true,
		restored: [],
		deleted: [],
		skipped: [],
		errors: ["boom"],
	};
	const handle = makeCtx([codeLabel, "Code + conversation"]);
	await runRewind(handle.ctx, { store: storeWith(failed) });
	assert.deepEqual(handle.navigations, []);
	assert.equal(handle.notices[0].type, "error");
});

test("all scopes are offered in a stable order", () => {
	assert.deepEqual(
		[...REWIND_SCOPES],
		["Code + conversation", "Conversation only", "Code only", "Re-summarize from here"],
	);
});

test("currentTurnEntryId picks the last user message", () => {
	const withAssistant = [
		...branch,
		{
			type: "message",
			id: "a1",
			parentId: "u2",
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "assistant", content: [], timestamp: 0 },
		} as unknown as SessionEntry,
	];
	assert.equal(currentTurnEntryId(withAssistant), "u2");
	assert.equal(currentTurnEntryId([]), null);
});
