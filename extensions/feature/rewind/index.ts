import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { collectRewindPoints, type RewindPoint } from "./points.ts";

export const REWIND_COMMAND = "rewind";
export const REWIND_TITLE = "Rewind to before which prompt?";

/** 菜单标签 → 回合；序号保证标签唯一。 */
export function rewindOptions(points: readonly RewindPoint[]): Map<string, RewindPoint> {
	const options = new Map<string, RewindPoint>();
	points.forEach((point, index) => {
		options.set(`${index + 1}. ${point.preview}`, point);
	});
	return options;
}

export async function runRewind(ctx: ExtensionCommandContext): Promise<void> {
	if (!ctx.isIdle()) {
		ctx.ui.notify("Rewind needs an idle session. Wait for the current turn to finish.", "warning");
		return;
	}
	const points = collectRewindPoints(ctx.sessionManager.getBranch());
	if (points.length === 0) {
		ctx.ui.notify("No earlier user turns to rewind to.", "info");
		return;
	}
	const options = rewindOptions(points);
	const choice = await ctx.ui.select(REWIND_TITLE, [...options.keys()]);
	if (!choice) return;
	const point = options.get(choice);
	if (!point) return;

	let result: { cancelled: boolean };
	try {
		// 选择期间可能开始了新的回复或压缩；navigateTree 忙时会 reject。
		await ctx.waitForIdle();
		result = await ctx.navigateTree(point.targetId, { summarize: false });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		ctx.ui.notify(`Rewind failed: ${message}`, "error");
		return;
	}
	if (result.cancelled) return;
	ctx.ui.setEditorText(point.prompt);
	if (point.hasImages) {
		ctx.ui.notify("That turn had images; paste them again before sending.", "warning");
	}
}

export default function registerRewind(pi: ExtensionAPI): void {
	pi.registerCommand(REWIND_COMMAND, {
		description: "Roll the conversation back to before an earlier prompt",
		handler: async (_args, ctx) => {
			await runRewind(ctx);
		},
	});
}
