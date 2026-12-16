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
import type {
	RestorePlan,
	RestoreResult,
	SnapshotStore,
} from "../extensions/feature/rewind/snapshot-git.ts";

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

function planFor(result: RestoreResult): RestorePlan {
	const files = [
		...result.restored.map((path) => ({ path, action: "restore" as const })),
		...result.deleted.map((path) => ({ path, action: "delete" as const })),
		...result.conflicts.map((path) => ({ path, action: "conflict" as const })),
		...result.skipped.map((path) => ({ path, action: "skip" as const })),
		...result.unchanged.map((path) => ({ path, action: "unchanged" as const })),
	];
	return {
		turns: result.turnFound ? 1 : 0,
		files,
		pending: result.restored.length + result.deleted.length,
		conflicts: result.conflicts.length,
		skipped: result.skipped.length,
		unchanged: result.unchanged.length,
		unknown: 0,
	};
}

function storeWith(result: RestoreResult, hasCode = true): SnapshotStore {
	return {
		hasTurn: async () => hasCode,
		hasTurns: async () => hasCode,
		planRestore: async () => planFor(result),
		restoreTurn: async () => result,
		restoreRange: async () => result,
	} as unknown as SnapshotStore;
}

function okRestore(): RestoreResult {
	return {
		turnFound: true,
		restored: ["src/a.ts"],
		deleted: [],
		skipped: [],
		conflicts: [],
		unchanged: [],
		errors: [],
	};
}

interface Handle {
	ctx: ExtensionCommandContext;
	navigations: Array<{ targetId: string; options?: unknown }>;
	editor: string[];
	notices: Array<{ message: string; type?: string }>;
	selectTitles: string[];
	confirms: Array<{ title: string; message: string }>;
}

function makeCtx(
	choices: Array<string | undefined>,
	opts: {
		cancelled?: boolean;
		confirm?: boolean;
		idleTimes?: number;
		secondBranch?: SessionEntry[];
	} = {},
): Handle {
	const navigations: Handle["navigations"] = [];
	const editor: string[] = [];
	const notices: Handle["notices"] = [];
	const selectTitles: string[] = [];
	const confirms: Handle["confirms"] = [];
	let idleCalls = 0;
	let branchCalls = 0;
	const ctx = {
		cwd: "/tmp/rewind-code-test",
		isIdle: () => {
			idleCalls++;
			return idleCalls <= (opts.idleTimes ?? Number.POSITIVE_INFINITY);
		},
		waitForIdle: async () => {},
		sessionManager: {
			getBranch: () => {
				branchCalls++;
				return opts.secondBranch && branchCalls > 1 ? opts.secondBranch : branch;
			},
		},
		ui: {
			select: async (title: string, options: string[]) => {
				selectTitles.push(title);
				assert.ok(options.length > 0);
				return choices.shift();
			},
			confirm: async (title: string, message: string) => {
				confirms.push({ title, message });
				return opts.confirm ?? true;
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
	return { ctx, navigations, editor, notices, selectTitles, confirms };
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
		conflicts: [],
		unchanged: [],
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

test("declining the confirmation leaves code and conversation untouched", async () => {
	let restoredCalls = 0;
	const result = okRestore();
	const store = {
		hasTurn: async () => true,
		hasTurns: async () => true,
		planRestore: async () => planFor(result),
		restoreRange: async () => {
			restoredCalls++;
			return result;
		},
	} as unknown as SnapshotStore;
	const handle = makeCtx([codeLabel, "Code + conversation"], { confirm: false });
	await runRewind(handle.ctx, { store });
	assert.equal(restoredCalls, 0);
	assert.deepEqual(handle.navigations, []);
	assert.equal(handle.confirms.length, 1);
});

test("all-skipped restore does not advance the conversation", async () => {
	const skipped: RestoreResult = {
		turnFound: true,
		restored: [],
		deleted: [],
		skipped: ["a.txt: too-large"],
		conflicts: [],
		unchanged: [],
		errors: [],
	};
	const handle = makeCtx([codeLabel, "Code + conversation"]);
	await runRewind(handle.ctx, { store: storeWith(skipped) });
	assert.deepEqual(handle.navigations, []);
	assert.deepEqual(handle.confirms, []);
	assert.match(handle.notices.at(-1)?.message ?? "", /incomplete/i);
});

test("conflict plan stops before touching files or conversation", async () => {
	const conflict: RestoreResult = {
		turnFound: true,
		restored: [],
		deleted: [],
		skipped: [],
		conflicts: ["a.txt: changed outside tracked edits"],
		unchanged: [],
		errors: [],
	};
	let restoredCalls = 0;
	const store = {
		hasTurn: async () => true,
		hasTurns: async () => true,
		planRestore: async () => planFor(conflict),
		restoreRange: async () => {
			restoredCalls++;
			return conflict;
		},
	} as unknown as SnapshotStore;
	const handle = makeCtx([codeLabel, "Code + conversation"]);
	await runRewind(handle.ctx, { store });
	assert.equal(restoredCalls, 0);
	assert.deepEqual(handle.navigations, []);
	assert.equal(handle.notices[0].type, "error");
	assert.match(handle.notices[0].message, /conflict/i);
});

test("later turns in the branch make code available for an earlier turn", async () => {
	const searched: string[][] = [];
	const restoredRanges: string[][] = [];
	const store = {
		hasTurn: async () => false,
		hasTurns: async (ids: readonly string[]) => {
			searched.push([...ids]);
			return ids.includes("u2");
		},
		planRestore: async () => planFor(okRestore()),
		restoreRange: async (ids: readonly string[]) => {
			restoredRanges.push([...ids]);
			return okRestore();
		},
	} as unknown as SnapshotStore;
	const handle = makeCtx(["2. first prompt  [code]", "Code only"]);
	await runRewind(handle.ctx, { store });
	assert.ok(searched.some((ids) => ids.join(",") === "u1,u2"));
	assert.deepEqual(restoredRanges, [["u1", "u2"]]);
	assert.equal(handle.notices[0].type, "info");
});

test("a session that becomes busy before restore changes no files", async () => {
	let restoredCalls = 0;
	const result = okRestore();
	const store = {
		hasTurn: async () => true,
		hasTurns: async () => true,
		planRestore: async () => planFor(result),
		restoreRange: async () => {
			restoredCalls++;
			return result;
		},
	} as unknown as SnapshotStore;
	const handle = makeCtx([codeLabel, "Code + conversation"], { idleTimes: 1 });
	await runRewind(handle.ctx, { store });
	assert.equal(restoredCalls, 0);
	assert.deepEqual(handle.navigations, []);
	assert.match(handle.notices[0].message, /no files changed/);
});

test("a session that becomes busy during restore does not move the conversation", async () => {
	const handle = makeCtx([codeLabel, "Code + conversation"], { idleTimes: 2 });
	await runRewind(handle.ctx, { store: storeWith(okRestore()) });
	assert.deepEqual(handle.navigations, []);
	assert.deepEqual(handle.editor, []);
	assert.match(handle.notices[0].message, /Code was already restored/);
	assert.equal(handle.notices[0].type, "warning");
});

test("a branch that changes during restore is not navigated", async () => {
	const changed = [
		...branch,
		{
			type: "message",
			id: "u3",
			parentId: "u2",
			timestamp: "2026-01-01T00:00:00.000Z",
			message: {
				role: "user",
				content: [{ type: "text", text: "third" }],
				timestamp: 0,
			},
		} as unknown as SessionEntry,
	];
	const handle = makeCtx([codeLabel, "Code + conversation"], { secondBranch: changed });
	await runRewind(handle.ctx, { store: storeWith(okRestore()) });
	assert.deepEqual(handle.navigations, []);
	assert.match(handle.notices[0].message, /Conversation changed during rewind/);
});

test("a partial restore keeps the conversation in place", async () => {
	const partial: RestoreResult = {
		turnFound: true,
		restored: ["a.txt"],
		deleted: [],
		skipped: [],
		conflicts: [],
		unchanged: [],
		errors: ["b.txt: boom"],
	};
	const handle = makeCtx([codeLabel, "Code + conversation"]);
	await runRewind(handle.ctx, { store: storeWith(partial) });
	assert.deepEqual(handle.navigations, []);
	assert.equal(handle.notices[0].type, "warning");
	assert.match(handle.notices[0].message, /incomplete/i);
});
