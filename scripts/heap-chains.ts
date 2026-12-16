/**
 * 输出某类节点到 GC 根的保留链（每个节点取一个保留者），用于定位 /reload 泄漏。
 *
 * 用法：node --experimental-strip-types scripts/heap-chains.ts <snapshot> [type] [name] [topN]
 */
import { readFileSync } from "node:fs";

const [path, typeArg = "object", nameArg = "Module", topArg] = process.argv.slice(2);
if (!path) {
	console.error("用法: heap-chains.ts <snapshot> [type] [name] [topN]");
	process.exit(1);
}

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
const nodeCount = nodes.length / nodeStride;

function nodeType(index: number): string {
	return typeNames[nodes[index * nodeStride + typeSlot] as number] ?? "?";
}
function nodeName(index: number): string {
	return strings[nodes[index * nodeStride + nameSlot] as number] ?? "?";
}

const reverse = new Int32Array(nodeCount).fill(-1);
let edgeCursor = 0;
for (let index = 0; index < nodeCount; index++) {
	const edgeCount = nodes[index * nodeStride + edgeCountSlot] as number;
	for (let offset = 0; offset < edgeCount; offset++) {
		const to = (edges[(edgeCursor + offset) * edgeStride + toSlot] as number) / nodeStride;
		if (to >= 0 && to < nodeCount) reverse[to] = index;
	}
	edgeCursor += edgeCount;
}

const MAX_DEPTH = 16;
const chains = new Map<string, number>();
for (let index = 0; index < nodeCount; index++) {
	if (nodeType(index) !== typeArg || nodeName(index) !== nameArg) continue;
	const parts: string[] = [];
	let current = index;
	for (let depth = 0; depth < MAX_DEPTH; depth++) {
		const next = reverse[current] as number;
		if (next < 0 || next === current) break;
		parts.push(`${nodeType(next)}:${nodeName(next)}`);
		current = next;
	}
	const key = parts.join(" <- ");
	chains.set(key, (chains.get(key) ?? 0) + 1);
}

console.log(`保留链种类 ${chains.size}，目标 ${typeArg}:${nameArg} ${nodeCount} 节点中匹配`);
for (const [key, count] of [...chains.entries()]
	.sort((a, b) => b[1] - a[1])
	.slice(0, Number(topArg ?? 5))) {
	console.log(`\n[${count}]\n${key}`);
}
