/**
 * 泄漏探针（仅 CCSTYLE_LEAK_PROBE=1 时生效）。
 *
 * 每次 session_start / session_shutdown 追加一行 JSON：活跃资源直方图、
 * globalThis 槽位明细、模块缓存规模、强制 GC 后的 heapUsed / RSS。
 * 用于 /reload 反复重载时定位哪一类资源在累积。
 */
import { appendFileSync } from "node:fs";

const ENABLED = process.env.CCSTYLE_LEAK_PROBE === "1";
const PROBE_PATH =
	process.env.CCSTYLE_LEAK_PROBE_PATH ?? "/home/wjr/.cache/pi-tmp/pi-leak-probe.jsonl";

export function leakProbe(tag: string, extra: Record<string, unknown> = {}): void {
	if (!ENABLED) return;
	const resources = process.getActiveResourcesInfo();
	const histogram: Record<string, number> = {};
	for (const name of resources) histogram[name] = (histogram[name] ?? 0) + 1;
	const slotDetail: Array<{ name: string; kind: string; size?: number; detail?: string }> = [];
	for (const symbol of Object.getOwnPropertySymbols(globalThis)) {
		const description = symbol.description ?? "";
		if (!description) continue;
		let value: unknown;
		try {
			value = (globalThis as Record<symbol, unknown>)[symbol];
		} catch {
			continue;
		}
		let kind: string = typeof value;
		let size: number | undefined;
		if (Array.isArray(value)) {
			kind = "array";
			size = value.length;
		} else if (value instanceof Set) {
			kind = "set";
			size = value.size;
		} else if (value instanceof Map) {
			kind = "map";
			size = value.size;
		} else if (value && typeof value === "object") {
			kind = "object";
			size = Object.keys(value as Record<string, unknown>).length;
		}
		let detail: string | undefined;
		if (value && typeof value === "object") {
			const record = value as Record<string, unknown>;
			if (record.sinks instanceof Set) detail = `sinks=${record.sinks.size}`;
			if (record.timer) detail = `${detail ?? ""} timer=1`;
		}
		slotDetail.push({ name: description.slice(0, 48), kind, size, detail });
	}
	const moduleCache = (() => {
		try {
			const nodeModule = process.getBuiltinModule("node:module") as unknown as {
				_cache?: Record<string, unknown>;
			};
			return nodeModule._cache ? Object.keys(nodeModule._cache).length : -1;
		} catch {
			return -1;
		}
	})();
	const mainChildren = (() => {
		const main = (process as unknown as { mainModule?: { children?: unknown[] } }).mainModule;
		return main?.children?.length ?? -1;
	})();
	const gc = (globalThis as { gc?: () => void }).gc;
	if (typeof gc === "function") gc();
	const memory = process.memoryUsage();
	const line = {
		tag,
		at: new Date().toISOString(),
		pid: process.pid,
		resourceTotal: resources.length,
		histogram,
		slotDetail,
		moduleCache,
		mainChildren,
		heapUsedMB: Number((memory.heapUsed / 1024 / 1024).toFixed(2)),
		rssMB: Number((memory.rss / 1024 / 1024).toFixed(2)),
		...extra,
	};
	try {
		appendFileSync(PROBE_PATH, `${JSON.stringify(line)}\n`);
	} catch {
		/* 探针失败不影响主流程 */
	}
}
