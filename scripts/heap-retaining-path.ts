/**
 * 计算某类节点到 GC 根的真实最短保留路径（BFS，而非 heap-chains.ts 的单边近似）。
 *
 * 用法：node --experimental-strip-types scripts/heap-retaining-path.ts <snapshot> [type] [name] [topN]
 *
 * heap-chains.ts 每个节点只记一个保留者，模块图自环会导致路径在原地打转；
 * 本脚本先 BFS 出每个节点到根的距离，再从目标节点沿 dist-1 回溯，得到真实最短链。
 */
import { readFileSync } from "node:fs";

const [path, typeArg = "object", nameArg = "Module", topArg = "3"] = process.argv.slice(2);
if (!path) {
	console.error("用法: heap-retaining-path.ts <snapshot> [type] [name] [topN]");
	process.exit(1);
}

type Snapshot = {
	snapshot: {
		meta: {
			node_fields: string[];
			node_types: unknown[][];
			edge_fields: string[];
			edge_types: unknown[][];
		};
		node_count: number;
	};
	nodes: number[];
	edges: number[];
	strings: string[];
};

const snap = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
const meta = snap.snapshot.meta;
const nodeStride = meta.node_fields.length;
const edgeStride = meta.edge_fields.length;
const typeSlot = meta.node_fields.indexOf("type");
const nameSlot = meta.node_fields.indexOf("name");
const edgeCountSlot = meta.node_fields.indexOf("edge_count");
const edgeTypeSlot = meta.edge_fields.indexOf("type");
const toSlot = meta.edge_fields.indexOf("to_node");
const edgeNameSlot = meta.edge_fields.indexOf("name_or_index");
const typeNames = meta.node_types[typeSlot] as string[];
const edgeTypeNames = meta.edge_types[edgeTypeSlot] as string[];
const nodes = snap.nodes;
const edges = snap.edges;
const strings = snap.strings;
const nodeCount = nodes.length / nodeStride;

const nodeType = (index: number): string =>
	typeNames[nodes[index * nodeStride + typeSlot] as number] ?? "?";
const nodeName = (index: number): string =>
	strings[nodes[index * nodeStride + nameSlot] as number] ?? "?";
const edgeTypeOf = (edgeIndex: number): string =>
	edgeTypeNames[edges[edgeIndex * edgeStride + edgeTypeSlot] as number] ?? "?";
const edgeTarget = (edgeIndex: number): number =>
	Math.floor((edges[edgeIndex * edgeStride + toSlot] as number) / nodeStride);

// 出边偏移（BFS 用）
const outOffset = new Uint32Array(nodeCount + 1);
for (let index = 0; index < nodeCount; index++) {
	outOffset[index + 1] = outOffset[index] + (nodes[index * nodeStride + edgeCountSlot] as number);
}

// 入边 CSR（回溯用），跳过 weak 边
const inOffset = new Uint32Array(nodeCount + 1);
for (let index = 0; index < outOffset[nodeCount]; index++) {
	if (edgeTypeOf(index) === "weak") continue;
	const target = edgeTarget(index);
	if (target >= 0 && target < nodeCount) inOffset[target + 1] += 1;
}
for (let index = 0; index < nodeCount; index++) inOffset[index + 1] += inOffset[index];
const retainers = new Int32Array(inOffset[nodeCount]);
const fill = Uint32Array.from(inOffset.subarray(0, nodeCount));
for (let node = 0; node < nodeCount; node++) {
	for (let index = outOffset[node]; index < outOffset[node + 1]; index++) {
		if (edgeTypeOf(index) === "weak") continue;
		const target = edgeTarget(index);
		if (target >= 0 && target < nodeCount) retainers[fill[target]++] = node;
	}
}

// BFS：根节点 0 的距离为 0
const dist = new Int32Array(nodeCount).fill(-1);
const queue = new Int32Array(nodeCount);
let head = 0;
let tail = 0;
if (nodeCount > 0) {
	dist[0] = 0;
	queue[tail++] = 0;
}
while (head < tail) {
	const current = queue[head++] as number;
	const next = dist[current] + 1;
	for (let index = outOffset[current]; index < outOffset[current + 1]; index++) {
		if (edgeTypeOf(index) === "weak") continue;
		const target = edgeTarget(index);
		if (target < 0 || target >= nodeCount || dist[target] >= 0) continue;
		dist[target] = next;
		queue[tail++] = target;
	}
}

const chainFor = (target: number): { nodes: number[]; edges: string[] } | undefined => {
	if (dist[target] < 0) return undefined;
	const chainNodes = [target];
	const chainEdges: string[] = [];
	let current = target;
	let guard = 0;
	while (current !== 0 && guard++ < 256) {
		let next = -1;
		for (let index = inOffset[current]; index < inOffset[current + 1]; index++) {
			const candidate = retainers[index] as number;
			if (dist[candidate] === dist[current] - 1) {
				next = candidate;
				break;
			}
		}
		if (next < 0) break;
		// 找 candidate -> current 的边名
		let label = "";
		for (let index = outOffset[next]; index < outOffset[next + 1]; index++) {
			if (edgeTarget(index) !== current) continue;
			if (edgeTypeOf(index) === "weak") continue;
			const nameIndex = edges[index * edgeStride + edgeNameSlot] as number;
			const edgeType = edgeTypeOf(index);
			label = `${edgeType}:${edgeType === "element" ? String(nameIndex) : (strings[nameIndex] ?? String(nameIndex))}`;
			break;
		}
		chainEdges.unshift(label);
		chainNodes.push(next);
		current = next;
	}
	return { nodes: chainNodes.reverse(), edges: chainEdges };
};

const matches: number[] = [];
for (let index = 0; index < nodeCount; index++) {
	if (nodeType(index) !== typeArg || nodeName(index) !== nameArg) continue;
	matches.push(index);
}

console.log(`匹配 ${matches.length} 个 ${typeArg}:${nameArg}，节点总数 ${nodeCount}`);

const shapes = new Map<string, number>();
const examples = new Map<string, number[]>();
for (const target of matches) {
	const chain = chainFor(target);
	if (!chain) continue;
	const shape = chain.nodes
		.map((index, position) => {
			const label = chain.edges[position - 1];
			return `${label ? `-[${label}]->` : ""}${nodeType(index)}:${nodeName(index)}`;
		})
		.join(" ");
	shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
	if (!examples.has(shape)) examples.set(shape, chain.nodes);
}

console.log(`可达根的路径种类 ${shapes.size}`);
for (const [shape, count] of [...shapes.entries()]
	.sort((a, b) => b[1] - a[1])
	.slice(0, Number(topArg))) {
	const chain = examples.get(shape) ?? [];
	console.log(`\n[${count}] 长度 ${chain.length}`);
	console.log(shape);
}
