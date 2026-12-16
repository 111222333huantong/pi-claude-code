/**
 * 打印某类节点的直接保留者（一跳），用于定位 /reload 泄漏的持有者。
 *
 * 用法：node --experimental-strip-types scripts/heap-retainers.ts <snapshot> [type] [name] [topN]
 */
import { readFileSync } from "node:fs";

const [path, typeArg = "object", nameArg = "Module", topArg] = process.argv.slice(2);
if (!path) {
	console.error("用法: heap-retainers.ts <snapshot> [type] [name] [topN]");
	process.exit(1);
}
const top = Number(topArg ?? 15);

type Snapshot = {
	snapshot: {
		meta: { node_fields: string[]; node_types: unknown[][]; edge_fields: string[] };
	};
	nodes: number[];
	edges: number[];
	strings: string[];
};

const snap = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
const nodeFields = snap.snapshot.meta.node_fields;
const edgeFields = snap.snapshot.meta.edge_fields;
const nodeStride = nodeFields.length;
const edgeStride = edgeFields.length;
const typeSlot = nodeFields.indexOf("type");
const nameSlot = nodeFields.indexOf("name");
const edgeCountSlot = nodeFields.indexOf("edge_count");
const toSlot = edgeFields.indexOf("to_node");
const typeNames = snap.snapshot.meta.node_types[typeSlot] as string[];
const nodes = snap.nodes;
const edges = snap.edges;
const strings = snap.strings;

function nodeType(nodeIndex: number): string {
	return typeNames[nodes[nodeIndex * nodeStride + typeSlot] as number] ?? "?";
}
function nodeName(nodeIndex: number): string {
	return strings[nodes[nodeIndex * nodeStride + nameSlot] as number] ?? "?";
}

const targets = new Set<number>();
for (let index = 0; index < nodes.length / nodeStride; index++) {
	if (nodeType(index) === typeArg && nodeName(index) === nameArg) targets.add(index);
}
console.log(`目标 ${typeArg}:${nameArg} 共 ${targets.size} 个`);

const counts = new Map<string, number>();
let edgeCursor = 0;
for (let index = 0; index < nodes.length / nodeStride; index++) {
	const edgeCount = nodes[index * nodeStride + edgeCountSlot] as number;
	for (let offset = 0; offset < edgeCount; offset++) {
		const to = edges[(edgeCursor + offset) * edgeStride + toSlot] as number;
		if (targets.has(to / nodeStride)) {
			const key = `${nodeType(index)}:${nodeName(index)}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	edgeCursor += edgeCount;
}

console.log(`\n直接保留者前 ${top}:`);
for (const [key, count] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)) {
	console.log(`${String(count).padStart(7)}\t${key}`);
}
