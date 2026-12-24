/**
 * 会话用量累计（纯函数）：扫 session entries 累加 token 与 cost。
 *
 * 口径与 zhuxixi-pi-statusbar `cacheSummary` 对齐：
 * - assistant 消息（含 usage）全加；
 * - toolResult / compaction / branch_summary 带 usage 才加；
 * - 其余 entry 忽略。天然扛 compaction 与分支切换。
 */
import type { Usage } from "@earendil-works/pi-ai";

export interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

/** 最近一条 assistant 消息的缓存相关用量（用于 cache 命中率）。 */
export interface AssistantUsageSample {
	input: number;
	cacheRead: number;
	cacheWrite: number;
}

export const EMPTY_USAGE_TOTALS: UsageTotals = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	cost: 0,
};

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function addUsage(total: UsageTotals, usage: Partial<Usage> | undefined | null): void {
	if (!usage || typeof usage !== "object") return;
	if (isFiniteNumber(usage.input)) total.input += usage.input;
	if (isFiniteNumber(usage.output)) total.output += usage.output;
	if (isFiniteNumber(usage.cacheRead)) total.cacheRead += usage.cacheRead;
	if (isFiniteNumber(usage.cacheWrite)) total.cacheWrite += usage.cacheWrite;
	const costTotal = (usage.cost as { total?: unknown } | undefined)?.total;
	if (isFiniteNumber(costTotal)) total.cost += costTotal;
}

interface EntryLike {
	type?: unknown;
	message?: { role?: unknown; usage?: Partial<Usage> | null };
	usage?: Partial<Usage> | null;
}

/** 累加单条 session entry；输入未知形状一律容错，永不抛。 */
export function accumulateEntryUsage(total: UsageTotals, raw: unknown): void {
	if (!raw || typeof raw !== "object") return;
	const entry = raw as EntryLike;
	if (entry.type === "message") {
		if (entry.message?.role === "assistant") addUsage(total, entry.message.usage);
		return;
	}
	// toolResult / compaction / branch_summary / custom_message：带 usage 才加。
	addUsage(total, entry.usage);
}

function nonNegativeNumber(value: unknown): number {
	return isFiniteNumber(value) && value > 0 ? value : 0;
}

/**
 * 最近一条 assistant 消息的缓存样本。
 * undefined = 不是 assistant；null = assistant 没有可用 token usage。
 */
function assistantSampleOf(raw: unknown): AssistantUsageSample | null | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const entry = raw as EntryLike;
	if (entry.type !== "message" || entry.message?.role !== "assistant") return undefined;
	const usage = entry.message.usage;
	if (!usage || typeof usage !== "object") return null;
	const sample: AssistantUsageSample = {
		input: nonNegativeNumber(usage.input),
		cacheRead: nonNegativeNumber(usage.cacheRead),
		cacheWrite: nonNegativeNumber(usage.cacheWrite),
	};
	return sample.input + sample.cacheRead + sample.cacheWrite > 0 ? sample : null;
}

/** 最近一条 assistant 的 cacheRead 命中率（0–100）；无数据或总量为 0 返回 null。 */
export function cacheHitPercent(sample: AssistantUsageSample | null | undefined): number | null {
	if (!sample) return null;
	const total = sample.input + sample.cacheRead + sample.cacheWrite;
	if (!Number.isFinite(total) || total <= 0) return null;
	return (sample.cacheRead * 100) / total;
}

function scanUsage(entries: readonly unknown[]): {
	totals: UsageTotals;
	lastAssistant: AssistantUsageSample | null;
} {
	const totals: UsageTotals = { ...EMPTY_USAGE_TOTALS };
	let hasSample = false;
	let lastInput = 0;
	let lastCacheRead = 0;
	let lastCacheWrite = 0;
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as EntryLike;
		if (entry.type === "message") {
			const message = entry.message;
			if (message?.role !== "assistant") continue;
			const usage = message.usage;
			if (!usage || typeof usage !== "object") {
				hasSample = false;
				continue;
			}
			addUsage(totals, usage);
			const input = nonNegativeNumber(usage.input);
			const cacheRead = nonNegativeNumber(usage.cacheRead);
			const cacheWrite = nonNegativeNumber(usage.cacheWrite);
			if (input + cacheRead + cacheWrite > 0) {
				hasSample = true;
				lastInput = input;
				lastCacheRead = cacheRead;
				lastCacheWrite = cacheWrite;
			} else {
				hasSample = false;
			}
			continue;
		}
		addUsage(totals, entry.usage);
	}
	return {
		totals,
		lastAssistant: hasSample
			? { input: lastInput, cacheRead: lastCacheRead, cacheWrite: lastCacheWrite }
			: null,
	};
}

/** 单遍累计；输入未知形状一律容错，永不抛。 */
export function summarizeUsage(entries: readonly unknown[]): UsageTotals {
	return scanUsage(entries).totals;
}

/** collectUsage 需要的最小会话接口（SessionManager 天然满足）。 */
export interface UsageEntrySource {
	getLeafId(): string | null;
	getEntry(id: string): unknown;
	getBranch(): readonly unknown[];
}

export interface UsageCache {
	leafId: string | null;
	totals: UsageTotals;
	/** 最近一条 assistant 消息的缓存相关用量；无则 null（旧缓存对象可缺省）。 */
	lastAssistant?: AssistantUsageSample | null;
}

/** 父链防环上限；正常会话远达不到，只防损坏的 parentId。 */
const MAX_PARENT_WALK = 100_000;

/**
 * 增量累计会话用量：叶子没变直接复用；叶子是缓存叶子的后代时只累加新增 entry；
 * 分支切换 / 回退 / compaction 导致找不到共同祖先时回退全量扫描。
 *
 * 返回新缓存；调用方原样保存即可（不修改传入的 cached）。
 */
export function collectUsage(
	source: UsageEntrySource,
	cached: UsageCache | null,
): { totals: UsageTotals; cache: UsageCache | null } {
	let leafId: string | null = null;
	try {
		leafId = source.getLeafId();
	} catch {
		return { totals: { ...EMPTY_USAGE_TOTALS }, cache: null };
	}
	if (cached && leafId !== null && cached.leafId === leafId) {
		return { totals: cached.totals, cache: cached };
	}

	if (cached && leafId !== null && cached.leafId !== null) {
		const delta: unknown[] = [];
		let cursor: string | null = leafId;
		let hit = false;
		for (let guard = 0; cursor !== null && guard < MAX_PARENT_WALK; guard++) {
			if (cursor === cached.leafId) {
				hit = true;
				break;
			}
			let entry: unknown;
			try {
				entry = source.getEntry(cursor);
			} catch {
				break;
			}
			if (!entry) break;
			delta.push(entry);
			const parentId = (entry as { parentId?: unknown }).parentId;
			cursor = typeof parentId === "string" ? parentId : null;
		}
		if (hit) {
			const totals = { ...cached.totals };
			let lastAssistant = cached.lastAssistant ?? null;
			for (let index = delta.length - 1; index >= 0; index--) {
				const entry = delta[index];
				accumulateEntryUsage(totals, entry);
				const sample = assistantSampleOf(entry);
				if (sample !== undefined) lastAssistant = sample;
			}
			return { totals, cache: { leafId, totals, lastAssistant } };
		}
	}

	let totals: UsageTotals;
	let lastAssistant: AssistantUsageSample | null = null;
	try {
		const scanned = scanUsage(source.getBranch());
		totals = scanned.totals;
		lastAssistant = scanned.lastAssistant;
	} catch {
		totals = { ...EMPTY_USAGE_TOTALS };
	}
	return { totals, cache: leafId === null ? null : { leafId, totals, lastAssistant } };
}
