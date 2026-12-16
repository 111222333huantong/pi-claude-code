import type {
	ExtensionAPI,
	ExtensionCommandContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { config } from "../../config/config.ts";
import { collectRewindPoints, type RewindPoint } from "./points.ts";
import {
	createSnapshotStore,
	type RestorePlan,
	type RestoreResult,
	type SnapshotStore,
} from "./snapshot-git.ts";

export const REWIND_COMMAND = "rewind";
export const REWIND_TITLE = "Rewind to before which prompt?";
export const REWIND_SCOPE_TITLE = "Rewind code and/or conversation?";
export const REWIND_SCOPES = [
	"Code + conversation",
	"Conversation only",
	"Code only",
	"Re-summarize from here",
] as const;

export type RewindScope = (typeof REWIND_SCOPES)[number];

export interface RewindDeps {
	store?: SnapshotStore;
}

const stores = new Map<string, SnapshotStore>();

function storeFor(cwd: string): SnapshotStore {
	let store = stores.get(cwd);
	if (!store) {
		store = createSnapshotStore({ projectCwd: cwd });
		stores.set(cwd, store);
	}
	return store;
}

/** 菜单标签 → 回合；序号保证标签唯一。有代码快照的回合标 [code]。 */
export function rewindOptions(
	points: readonly RewindPoint[],
	codeEntryIds: ReadonlySet<string> = new Set(),
): Map<string, RewindPoint> {
	const options = new Map<string, RewindPoint>();
	points.forEach((point, index) => {
		const suffix = codeEntryIds.has(point.entryId) ? "  [code]" : "";
		options.set(`${index + 1}. ${point.preview}${suffix}`, point);
	});
	return options;
}

/** 当前分支里最后一条用户消息；工具调用归属到它所在的用户回合。 */
export function currentTurnEntryId(branch: readonly SessionEntry[]): string | null {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "message") continue;
		if (entry.message.role !== "user") continue;
		return entry.id;
	}
	return null;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** 目标回合到当前叶子的分支区间；store 只认区间内的快照回合。 */
export function rangeEntryIds(branch: readonly SessionEntry[], entryId: string): string[] {
	const index = branch.findIndex((entry) => entry.id === entryId);
	if (index < 0) return [entryId];
	return branch.slice(index).map((entry) => entry.id);
}

export type RestoreOutcome = "complete" | "partial" | "failed" | "conflict" | "unavailable";

export function restoreOutcome(result: RestoreResult): RestoreOutcome {
	const applied = result.restored.length + result.deleted.length;
	const known = applied + result.unchanged.length;
	if (known === 0 && result.errors.length > 0) return "failed";
	if (result.conflicts.length > 0) return "conflict";
	if (result.errors.length > 0 || result.skipped.length > 0) return "partial";
	if (known === 0) return "unavailable";
	return "complete";
}

function planSummary(plan: RestorePlan): string {
	const lines = [`${plan.turns} turn(s) · ${plan.files.length} file(s)`];
	const marks: Record<string, string> = {
		restore: "M",
		delete: "D",
		conflict: "!",
		skip: "-",
		unchanged: "=",
	};
	for (const file of plan.files.slice(0, 10)) {
		const reason = file.reason ? ` — ${file.reason}` : "";
		lines.push(`${marks[file.action] ?? "?"} ${file.path}${reason}`);
	}
	if (plan.files.length > 10) lines.push(`… ${plan.files.length - 10} more`);
	const notes: string[] = [];
	if (plan.pending > 0) notes.push(`${plan.pending} to apply`);
	if (plan.conflicts > 0) notes.push(`${plan.conflicts} conflict(s)`);
	if (plan.skipped > 0) notes.push(`${plan.skipped} skipped`);
	if (plan.unknown > 0) notes.push(`${plan.unknown} unverified`);
	if (notes.length > 0) lines.push(notes.join(" · "));
	lines.push("Untracked shell edits are not covered.");
	return lines.join("\n");
}

function failedRestore(error: unknown): RestoreResult {
	return {
		turnFound: false,
		restored: [],
		deleted: [],
		skipped: [],
		conflicts: [],
		unchanged: [],
		errors: [messageOf(error)],
	};
}

function backupNote(result: RestoreResult): string {
	return result.backupPath ? ` Backup: ${result.backupPath}.` : "";
}

function restoreSummary(result: RestoreResult): string {
	const parts: string[] = [];
	if (result.restored.length > 0) parts.push(`restored ${result.restored.length} file(s)`);
	if (result.deleted.length > 0) parts.push(`deleted ${result.deleted.length} new file(s)`);
	if (result.unchanged.length > 0) parts.push(`already at target ${result.unchanged.length}`);
	if (result.skipped.length > 0) parts.push(`skipped ${result.skipped.length}`);
	if (result.conflicts.length > 0) parts.push(`conflicts ${result.conflicts.length}`);
	if (result.errors.length > 0) parts.push(`failed ${result.errors.length}`);
	return parts.length > 0 ? `Code: ${parts.join(", ")}.` : "Code: no files changed.";
}

export async function runRewind(
	ctx: ExtensionCommandContext,
	deps: RewindDeps = {},
): Promise<void> {
	if (!ctx.isIdle()) {
		ctx.ui.notify("Rewind needs an idle session. Wait for the current turn to finish.", "warning");
		return;
	}
	const branch = ctx.sessionManager.getBranch();
	const leafBefore = branch.at(-1)?.id ?? null;
	const points = collectRewindPoints(branch);
	if (points.length === 0) {
		ctx.ui.notify("No earlier user turns to rewind to.", "info");
		return;
	}

	const store = deps.store ?? storeFor(ctx.cwd ?? process.cwd());
	const codeEntryIds = new Set<string>();
	const codeRanges = new Map<string, string[]>();
	for (const point of points) {
		const rangeIds = rangeEntryIds(branch, point.entryId);
		const hasCode = await store.hasTurns(rangeIds).catch(() => false);
		if (hasCode) {
			codeEntryIds.add(point.entryId);
			codeRanges.set(point.entryId, rangeIds);
		}
	}

	const options = rewindOptions(points, codeEntryIds);
	const choice = await ctx.ui.select(REWIND_TITLE, [...options.keys()]);
	if (!choice) return;
	const point = options.get(choice);
	if (!point) return;

	let scope: RewindScope = "Conversation only";
	if (codeEntryIds.has(point.entryId)) {
		const picked = await ctx.ui.select(REWIND_SCOPE_TITLE, [...REWIND_SCOPES]);
		if (!picked) return;
		scope = picked as RewindScope;
	}

	const wantsCode = scope === "Code + conversation" || scope === "Code only";
	const wantsConversation = scope !== "Code only";
	const summarize = scope === "Re-summarize from here";

	let restored: RestoreResult | undefined;
	if (wantsCode) {
		const rangeIds = codeRanges.get(point.entryId) ?? [point.entryId];
		let plan: RestorePlan;
		try {
			plan = await store.planRestore(rangeIds);
		} catch (error) {
			ctx.ui.notify(
				`Code restore failed; conversation left untouched. ${messageOf(error)}`,
				"error",
			);
			return;
		}
		if (plan.turns === 0) {
			ctx.ui.notify("No code baseline for that range; conversation left untouched.", "warning");
			return;
		}
		if (plan.conflicts > 0) {
			ctx.ui.notify(
				`Code restore conflict (${plan.conflicts} file(s)); review the files before retrying. Conversation left untouched.`,
				"error",
			);
			return;
		}
		if (plan.pending > 0) {
			const confirmed = await ctx.ui.confirm(
				`Restore code to before “${point.preview}”?`,
				planSummary(plan),
			);
			if (!confirmed) return;
		}
		if (!ctx.isIdle()) {
			ctx.ui.notify("Session became busy before restore; no files changed.", "warning");
			return;
		}
		restored = await store.restoreRange(rangeIds).catch(failedRestore);
		const outcome = restoreOutcome(restored);
		if (outcome !== "complete") {
			const type = outcome === "failed" ? "error" : "warning";
			const suffix = wantsConversation
				? " Conversation left unchanged; run /rewind again for conversation only."
				: "";
			ctx.ui.notify(`${restoreSummary(restored)} Restore is incomplete.${suffix}`, type);
			return;
		}
	}

	if (!wantsConversation) {
		if (restored) {
			const type = restored.errors.length > 0 ? "warning" : "info";
			ctx.ui.notify(`${restoreSummary(restored)}${backupNote(restored)}`, type);
		}
		return;
	}

	// 恢复和导航不是原子事务：导航前重查会话是否仍在原分支、是否空闲。
	let result: { cancelled: boolean };
	const leafNow = ctx.sessionManager.getBranch().at(-1)?.id ?? null;
	if (leafNow !== leafBefore || !ctx.isIdle()) {
		const reason =
			leafNow !== leafBefore
				? "Conversation changed during rewind."
				: "Session became busy during rewind.";
		const suffix = restored
			? ` Code was already restored.${backupNote(restored)} Run /rewind again for conversation only.`
			: " Nothing was changed.";
		ctx.ui.notify(`${reason}${suffix}`, "warning");
		return;
	}
	try {
		result = await ctx.navigateTree(point.targetId, { summarize });
	} catch (error) {
		const suffix = restored
			? ` Code was already restored.${backupNote(restored)} Run /rewind again for conversation only.`
			: "";
		ctx.ui.notify(`Rewind failed: ${messageOf(error)}${suffix}`, "error");
		return;
	}

	if (result.cancelled) {
		if (restored) {
			ctx.ui.notify(
				`Code restored; conversation unchanged. Run /rewind again for conversation only.${backupNote(restored)}`,
				"warning",
			);
		}
		return;
	}

	if (!summarize) ctx.ui.setEditorText(point.prompt);
	if (restored) {
		const type = restored.errors.length > 0 ? "warning" : "info";
		ctx.ui.notify(`${restoreSummary(restored)}${backupNote(restored)}`, type);
	}
	if (!summarize && point.hasImages) {
		ctx.ui.notify("That turn had images; paste them again before sending.", "warning");
	}
}

export default function registerRewind(pi: ExtensionAPI): void {
	// 代码快照：每次 edit/write 前把该回合第一次碰到的文件存进 shadow git。
	// 失败绝不阻断工具执行；tool_call 处理器是 await 的，所以这里保持短路径。
	pi.on("tool_call", async (event, ctx) => {
		if (!config.rewindCodeSnapshots) return;
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const entryId = currentTurnEntryId(ctx.sessionManager.getBranch());
		if (!entryId) return;
		try {
			await storeFor(ctx.cwd).captureBeforeTool(event.toolName, event.input, entryId);
		} catch {
			// 快照失败不阻断 edit/write。
		}
	});

	// 写成功后记录内容指纹，用来识别之后的手动修改、Shell 修改或其他进程写入。
	pi.on("tool_result", async (event, ctx) => {
		if (!config.rewindCodeSnapshots) return;
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const entryId = currentTurnEntryId(ctx.sessionManager.getBranch());
		if (!entryId) return;
		try {
			await storeFor(ctx.cwd).recordAfterTool(event.toolName, event.input, entryId, event.isError);
		} catch {
			// 指纹失败不影响工具结果。
		}
	});

	pi.registerCommand(REWIND_COMMAND, {
		description: "Roll the conversation and code back to before an earlier prompt",
		handler: async (_args, ctx) => {
			await runRewind(ctx);
		},
	});
}
