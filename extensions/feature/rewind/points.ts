import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";

export const REWIND_POINT_LIMIT = 20;
export const REWIND_PREVIEW_MAX = 80;

export interface RewindPoint {
	/** 用户消息条目 id。 */
	entryId: string;
	/** 截断目标：该用户消息的父条目，导航后上下文停在这一步。 */
	targetId: string;
	/** 该回合的完整文本（用于回填编辑器）。 */
	prompt: string;
	/** 菜单里的一行预览。 */
	preview: string;
	/** 该回合带图片附件；回填只能恢复文字。 */
	hasImages: boolean;
	timestamp: string;
}

function messageText(entry: SessionMessageEntry): { text: string; hasImages: boolean } {
	const message = entry.message;
	if (message.role !== "user") return { text: "", hasImages: false };
	const content = message.content;
	if (typeof content === "string") return { text: content.trim(), hasImages: false };
	const parts: string[] = [];
	let hasImages = false;
	for (const block of content) {
		if (block.type === "text") parts.push(block.text);
		else if (block.type === "image") hasImages = true;
	}
	return { text: parts.join("\n").trim(), hasImages };
}

export function previewOf(text: string, hasImages: boolean): string {
	const first = text
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line.length > 0);
	const flat = (first ?? (hasImages ? "[Image]" : "")).replace(/\s+/g, " ");
	if (flat.length <= REWIND_PREVIEW_MAX) return flat;
	return `${flat.slice(0, REWIND_PREVIEW_MAX - 1)}…`;
}

/** 从当前分支（root → leaf）提取最近用户回合，返回顺序为新 → 旧。 */
export function collectRewindPoints(
	branch: readonly SessionEntry[],
	limit = REWIND_POINT_LIMIT,
): RewindPoint[] {
	const points: RewindPoint[] = [];
	for (let i = branch.length - 1; i >= 0 && points.length < limit; i--) {
		const entry = branch[i];
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role !== "user") continue;
		// 根节点没有可导航的父条目，回滚不到它之前。
		if (!entry.parentId) continue;
		const { text, hasImages } = messageText(entry);
		if (!text && !hasImages) continue;
		points.push({
			entryId: entry.id,
			targetId: entry.parentId,
			prompt: text,
			preview: previewOf(text, hasImages),
			hasImages,
			timestamp: entry.timestamp,
		});
	}
	return points;
}
