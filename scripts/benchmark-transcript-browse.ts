/**
 * Ctrl+O 浏览层基准：合成组件每项固定 5 行，测纯滚动的整屏渲染耗时。
 * 只统计扩展自有浏览层，不含真实 Markdown / Diff / 高亮成本。
 *
 * 运行：node --experimental-strip-types scripts/benchmark-transcript-browse.ts
 */
import { initTheme } from "@earendil-works/pi-coding-agent";
import { TranscriptView } from "../extensions/renderer/transcript-mode.ts";

initTheme("dark");

const ROWS = 40;
const WIDTH = 100;
const WARMUP_FRAMES = 5;
const SCROLL_FRAMES = 50;

function makeItems(count: number) {
	return Array.from({ length: count }, (_, index) => {
		const lines = Array.from({ length: 5 }, (_unused, row) => `item-${index} row-${row}`);
		return { view: { render: () => lines }, prompt: false };
	});
}

function percentile(values: number[], p: number): number {
	const sorted = [...values].sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
	return sorted[index] ?? 0;
}

function measure(count: number, cache: boolean): { p50: number; p95: number } {
	const items = makeItems(count);
	const view = new TranscriptView({
		rows: () => ROWS,
		items: () => items,
		// 不传签名即旧行为：每帧整屏重排。
		signature: cache ? () => "static" : undefined,
		theme: undefined,
		close: () => {},
		focused: () => true,
	});
	for (let frame = 0; frame < WARMUP_FRAMES; frame++) view.render(WIDTH);
	const samples: number[] = [];
	for (let frame = 0; frame < SCROLL_FRAMES; frame++) {
		view.handleMouse({ type: "wheel", wheelDelta: frame % 2 === 0 ? 1 : -1 });
		const start = performance.now();
		view.render(WIDTH);
		samples.push(performance.now() - start);
	}
	return { p50: percentile(samples, 0.5), p95: percentile(samples, 0.95) };
}

console.log("纯滚动单帧耗时（50 次滚轮，取 P50 / P95）");
for (const count of [200, 2000, 10000]) {
	const before = measure(count, false);
	const after = measure(count, true);
	const lines = count * 5;
	console.log(
		`${String(lines).padStart(6)} lines / ${String(count).padStart(5)} items: ` +
			`每帧重排 ${before.p50.toFixed(3)} / ${before.p95.toFixed(3)}ms → ` +
			`签名缓存 ${after.p50.toFixed(3)} / ${after.p95.toFixed(3)}ms`,
	);
}
