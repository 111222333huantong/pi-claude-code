import assert from "node:assert/strict";
import test from "node:test";
import { normalizeLines } from "./golden/harness.ts";
import { renderGoldenCases } from "./golden/render-cases.ts";

/**
 * 公开 registerToolRenderer 路径与旧原型补丁路径必须逐字同屏。
 *
 * 快照仍复用 tests/golden/*.txt（由 render-golden.test.ts 断言），这里只比较
 * 两条路径的实时输出：任一侧漂移都会失败，避免出现第二套需要同步的 golden。
 */
test("golden: 公开 renderer 与旧路径同屏", async (t) => {
	const legacy = await renderGoldenCases();
	const publicCases = await renderGoldenCases({ publicRenderer: true });
	// 防呆：场景被误删时不要静默通过。
	assert.ok(legacy.length >= 12, `expected at least 12 golden cases, got ${legacy.length}`);
	assert.equal(publicCases.length, legacy.length, "两条路径的场景数不一致");

	const publicByName = new Map(publicCases.map((item) => [item.name, item.lines]));
	for (const testCase of legacy) {
		await t.test(testCase.name, () => {
			const publicLines = publicByName.get(testCase.name);
			assert.ok(publicLines, `公开路径缺少场景 ${testCase.name}`);
			assert.deepEqual(normalizeLines(publicLines), normalizeLines(testCase.lines));
		});
	}
});
