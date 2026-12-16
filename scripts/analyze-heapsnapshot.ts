/**
 * 对比两份 V8 heap snapshot：按 (type, name) 聚合节点数与 self_size，输出增长最大的条目。
 *
 * 用法：node --experimental-strip-types scripts/analyze-heapsnapshot.ts <before> <after> [topN]
 */
import { readFileSync } from "node:fs";

type SnapshotFile = {
	snapshot: {
		meta: { node_fields: string[]; node_types: unknown[][] };
		node_count: number;
	};
	nodes: number[];
	strings: string[];
};

type Bucket = { count: number; size: number };

function aggregate(path: string): Map<string, Bucket> {
	const parsed = JSON.parse(readFileSync(path, "utf8")) as SnapshotFile;
	const fields = parsed.snapshot.meta.node_fields;
	const stride = fields.length;
	const typeSlot = fields.indexOf("type");
	const nameSlot = fields.indexOf("name");
	const sizeSlot = fields.indexOf("self_size");
	const typeNames = parsed.snapshot.meta.node_types[typeSlot] as string[];
	const nodes = parsed.nodes;
	const strings = parsed.strings;
	const out = new Map<string, Bucket>();
	for (let index = 0; index < nodes.length; index += stride) {
		const type = typeNames[nodes[index + typeSlot] as number] ?? "?";
		const name = strings[nodes[index + nameSlot] as number] ?? "?";
		const key = `${type}:${name}`;
		const size = nodes[index + sizeSlot] as number;
		const bucket = out.get(key);
		if (bucket) {
			bucket.count += 1;
			bucket.size += size;
		} else {
			out.set(key, { count: 1, size });
		}
	}
	return out;
}

function kb(bytes: number): string {
	return `${(bytes / 1024).toFixed(0)} KB`;
}

const [beforePath, afterPath, topArg] = process.argv.slice(2);
if (!beforePath || !afterPath) {
	console.error("用法: analyze-heapsnapshot.ts <before> <after> [topN]");
	process.exit(1);
}
const top = Number(topArg ?? 20);

const before = aggregate(beforePath);
const after = aggregate(afterPath);

let beforeTotal = 0;
for (const bucket of before.values()) beforeTotal += bucket.size;
let afterTotal = 0;
for (const bucket of after.values()) afterTotal += bucket.size;

const keys = new Set([...before.keys(), ...after.keys()]);
const rows = [...keys].map((key) => {
	const b = before.get(key) ?? { count: 0, size: 0 };
	const a = after.get(key) ?? { count: 0, size: 0 };
	return { key, countDelta: a.count - b.count, sizeDelta: a.size - b.size, count: a.count };
});

console.log(
	`总 self_size: ${kb(beforeTotal)} → ${kb(afterTotal)}（+${kb(afterTotal - beforeTotal)}）`,
);
console.log(`\n按 self_size 增长前 ${top}:`);
console.log(["self_size Δ", "count Δ", "count", "type:name"].join("\t"));
for (const row of [...rows].sort((x, y) => y.sizeDelta - x.sizeDelta).slice(0, top)) {
	console.log([kb(row.sizeDelta), String(row.countDelta), String(row.count), row.key].join("\t"));
}
console.log(`\n按节点数增长前 ${top}:`);
for (const row of [...rows].sort((x, y) => y.countDelta - x.countDelta).slice(0, top)) {
	console.log([String(row.countDelta), kb(row.sizeDelta), row.key].join("\t"));
}
