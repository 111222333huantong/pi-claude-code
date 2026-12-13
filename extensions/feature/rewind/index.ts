import type {
	ExtensionAPI,
	ExtensionCommandContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { config } from "../../config/config.ts";
import { collectRewindPoints, type RewindPoint } from "./points.ts";
import { createSnapshotStore, type RestoreResult, type SnapshotStore } from "./snapshot-git.ts";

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

function restoreSummary(result: RestoreResult): string {
	const parts: string[] = [];
	if (result.restored.length > 0) parts.push(`restored ${result.restored.length} file(s)`);
	if (result.deleted.length > 0) parts.push(`deleted ${result.deleted.length} new file(s)`);
	if (result.skipped.length > 0) parts.push(`skipped ${result.skipped.length}`);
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
	const points = collectRewindPoints(ctx.sessionManager.getBranch());
	if (points.length === 0) {
		ctx.ui.notify("No earlier user turns to rewind to.", "info");
		return;
	}

	const store = deps.store ?? storeFor(ctx.cwd ?? process.cwd());
	const codeEntryIds = new Set<string>();
	for (const point of points) {
		const hasCode = await store.hasTurn(point.entryId).catch(() => false);
		if (hasCode) codeEntryIds.add(point.entryId);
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
		restored = await store.restoreTurn(point.entryId).catch((error) => ({
			turnFound: false,
			restored: [],
			deleted: [],
			skipped: [],
			errors: [messageOf(error)],
		}));
		const nothingHappened = restored.restored.length === 0 && restored.deleted.length === 0;
		if (nothingHappened && (restored.errors.length > 0 || !restored.turnFound)) {
			ctx.ui.notify("Code restore failed; conversation left untouched.", "error");
			return;
		}
	}

	if (!wantsConversation) {
		if (restored) {
			const type = restored.errors.length > 0 ? "warning" : "info";
			ctx.ui.notify(restoreSummary(restored), type);
		}
		return;
	}

	let result: { cancelled: boolean };
	try {
		// 选择期间可能开始了新的回复或压缩；navigateTree 忙时会 reject。
		await ctx.waitForIdle();
		result = await ctx.navigateTree(point.targetId, { summarize });
	} catch (error) {
		const suffix = restored ? " Code was already restored." : "";
		ctx.ui.notify(`Rewind failed: ${messageOf(error)}${suffix}`, "error");
		return;
	}

	if (result.cancelled) {
		if (restored) {
			ctx.ui.notify(
				"Code restored; conversation unchanged. Run /rewind again for conversation only.",
				"warning",
			);
		}
		return;
	}

	if (!summarize) ctx.ui.setEditorText(point.prompt);
	if (restored) {
		const type = restored.errors.length > 0 ? "warning" : "info";
		ctx.ui.notify(restoreSummary(restored), type);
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

	pi.registerCommand(REWIND_COMMAND, {
		description: "Roll the conversation and code back to before an earlier prompt",
		handler: async (_args, ctx) => {
			await runRewind(ctx);
		},
	});
}
