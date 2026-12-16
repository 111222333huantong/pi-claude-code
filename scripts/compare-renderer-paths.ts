#!/usr/bin/env node
/**
 * A5 实验：同一套 golden 夹具分别走旧原型补丁与公开 registerToolRenderer。
 * 只读比较，不写任何快照文件。
 *
 *   node --experimental-strip-types scripts/compare-renderer-paths.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizeLines } from "../tests/golden/harness.ts";
import { renderGoldenCases } from "../tests/golden/render-cases.ts";

// 与 node --test 一致的判定：否则旧路径会被误判成“公开可用”而跳过原型补丁，
// 两边都退化成 Pi 原生渲染，比较结果失去意义。
process.env.NODE_TEST_CONTEXT ??= "1";

const toText = (lines: readonly string[]) => normalizeLines(lines).join("\n");

const legacyCases = await renderGoldenCases();
const publicCases = await renderGoldenCases({ publicRenderer: true });

const legacy = new Map(legacyCases.map((item) => [item.name, toText(item.lines)]));
const publicByName = new Map(publicCases.map((item) => [item.name, toText(item.lines)]));

const names = [...new Set([...legacy.keys(), ...publicByName.keys()])].sort();
let same = 0;
const differing: Array<{ name: string; legacyLines: string[]; publicLines: string[] }> = [];

for (const name of names) {
	const left = legacy.get(name);
	const right = publicByName.get(name);
	if (left === right) {
		same++;
		continue;
	}
	differing.push({
		name,
		legacyLines: left === undefined ? [] : left.split("\n"),
		publicLines: right === undefined ? [] : right.split("\n"),
	});
}

const dumpDir = process.env.COMPARE_DUMP;
if (dumpDir) {
	for (const [label, cases] of [
		["legacy", legacyCases],
		["public", publicCases],
	] as const) {
		for (const item of cases) {
			const file = join(dumpDir, label, `${item.name}.txt`);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, `${toText(item.lines)}\n`, "utf8");
		}
	}
	console.log(`dump: ${dumpDir}`);
}

console.log(`cases: ${names.length}  same: ${same}  different: ${differing.length}`);
for (const item of differing) {
	console.log(
		`\n=== ${item.name} (legacy ${item.legacyLines.length} lines / public ${item.publicLines.length} lines)`,
	);
	const max = Math.max(item.legacyLines.length, item.publicLines.length);
	let printed = 0;
	for (let index = 0; index < max; index++) {
		const left = item.legacyLines[index];
		const right = item.publicLines[index];
		if (left === right) continue;
		console.log(`  line ${index + 1}`);
		console.log(`  - ${JSON.stringify(left)}`);
		console.log(`  + ${JSON.stringify(right)}`);
		printed++;
		if (printed >= 12) {
			console.log("  ...");
			break;
		}
	}
}
