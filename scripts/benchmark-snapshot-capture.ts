/**
 * 快照捕获延迟基准：连续 65 个回合，每回合首次触碰一个约 1KiB 的已有文件。
 * 关注第 50 回合（保留上限）之后是否仍出现同步 GC 造成的长尾。
 *
 * 运行：node --experimental-strip-types scripts/benchmark-snapshot-capture.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { SnapshotStore } from "../extensions/feature/rewind/snapshot-git.ts";

function percentile(samples: number[], p: number): number {
	if (samples.length === 0) return 0;
	const sorted = [...samples].sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[index] ?? 0;
}

const root = mkdtempSync(join(tmpdir(), "rewind-bench-"));
const project = join(root, "project");
const storeRoot = join(root, "rewind");
const body = "x".repeat(1024);
mkdirSync(project, { recursive: true });

try {
	const store = new SnapshotStore({ projectCwd: project, root: storeRoot });
	const early: number[] = [];
	const late: number[] = [];
	const all: number[] = [];
	for (let index = 0; index < 65; index++) {
		const file = join(project, `file-${index}.txt`);
		writeFileSync(file, `${body}${index}`);
		const start = performance.now();
		await store.captureBeforeTool("write", { path: file }, `turn-${index}`);
		const elapsed = performance.now() - start;
		all.push(elapsed);
		if (index >= 1 && index <= 49) early.push(elapsed);
		else if (index >= 50) late.push(elapsed);
	}
	const maintenanceStart = performance.now();
	await store.flushMaintenance();
	const maintenanceElapsed = performance.now() - maintenanceStart;

	console.log(`captures: ${all.length}`);
	console.log(
		`turns 2-50   n=${early.length} P50=${percentile(early, 50).toFixed(2)}ms P95=${percentile(early, 95).toFixed(2)}ms`,
	);
	console.log(
		`turns 51-65  n=${late.length} P50=${percentile(late, 50).toFixed(2)}ms P95=${percentile(late, 95).toFixed(2)}ms`,
	);
	console.log(`flush maintenance: ${maintenanceElapsed.toFixed(2)}ms`);
} finally {
	rmSync(root, { recursive: true, force: true });
}
