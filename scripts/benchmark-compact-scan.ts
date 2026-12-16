/**
 * C4 基准：compact 模式整树扫描成本。
 *
 * 量两件事：
 * 1. walkComponentTree 全树遍历（collectMountedComponents 与各 refresh 用）；
 * 2. tailContainerOf / containerOfHost 的“找直属父容器”遍历（缓存失效时走这条）。
 *
 * 运行：node --experimental-strip-types scripts/benchmark-compact-scan.ts
 */
import { walkComponentTree } from "../extensions/utils/component-tree.ts";

const WARMUP = 20;
const SAMPLES = 200;

function percentile(samples: number[], p: number): number {
	if (samples.length === 0) return 0;
	const sorted = [...samples].sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[index] ?? 0;
}

function measure(run: () => void): { p50: number; p95: number } {
	for (let index = 0; index < WARMUP; index++) run();
	const samples: number[] = [];
	for (let index = 0; index < SAMPLES; index++) {
		const start = performance.now();
		run();
		samples.push(performance.now() - start);
	}
	return { p50: percentile(samples, 50), p95: percentile(samples, 95) };
}

type FakeComponent = {
	children: any[];
	getMountedRoots: () => any[];
};

function component(extra: Record<string, unknown> = {}): FakeComponent {
	return { children: [], getMountedRoots: () => [], ...extra };
}

/** 真实 transcript 形状：root → chat → 每条消息 → 2 个子组件。 */
function buildTree(messages: number): { root: FakeComponent; anchor: FakeComponent } {
	const root = component();
	const chat = component();
	root.children.push(chat);
	let anchor: FakeComponent | undefined;
	for (let index = 0; index < messages; index++) {
		const message = component({ toolCallId: `call-${index}` });
		message.children.push(component(), component());
		chat.children.push(message);
		anchor = message;
	}
	return { root, anchor: anchor as FakeComponent };
}

/** 与 tailContainerOf / containerOfHost 同款：找到包含 target 的直属父容器。 */
function findParent(root: FakeComponent, target: FakeComponent): FakeComponent | undefined {
	let found: FakeComponent | undefined;
	walkComponentTree(root, (value: any) => {
		if (found) return false;
		if (Array.isArray(value?.children) && value.children.includes(target)) {
			found = value;
			return false;
		}
		return undefined;
	});
	return found;
}

console.log("compact 整树扫描（P50 / P95，200 次采样）");
for (const messages of [200, 1000, 3000]) {
	const { root, anchor } = buildTree(messages);
	const nodes = messages * 3 + 2;
	const walk = measure(() => walkComponentTree(root, () => undefined));
	const parent = measure(() => findParent(root, anchor));
	console.log(
		`${String(messages).padStart(5)} messages / ${String(nodes).padStart(6)} nodes: ` +
			`全树遍历 ${walk.p50.toFixed(3)} / ${walk.p95.toFixed(3)}ms · ` +
			`找父容器 ${parent.p50.toFixed(3)} / ${parent.p95.toFixed(3)}ms`,
	);
}
