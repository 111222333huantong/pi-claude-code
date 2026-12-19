import assert from "node:assert/strict";
import test from "node:test";
import { collectBetFiles, extractSourceFiles } from "../scripts/check-upstream-drift.ts";

test("extractSourceFiles: 单文件", () => {
	assert.deepEqual(extractSourceFiles("packages/tui/src/components/markdown.ts"), {
		paths: ["packages/tui/src/components/markdown.ts"],
		unresolved: [],
	});
});

test("extractSourceFiles: + 同目录文件", () => {
	assert.deepEqual(extractSourceFiles("packages/tui/src/tui.ts + layout.ts"), {
		paths: ["packages/tui/src/tui.ts", "packages/tui/src/layout.ts"],
		unresolved: [],
	});
});

test("extractSourceFiles: 非文件描述进 unresolved", () => {
	const spec = extractSourceFiles("packages/tui/src/tui.ts + chatContainer 布局");
	assert.deepEqual(spec.paths, ["packages/tui/src/tui.ts"]);
	assert.equal(spec.unresolved.length, 1);
});

test("collectBetFiles: 覆盖全部押注", () => {
	const { files, unresolved } = collectBetFiles();
	assert.ok(files.length >= 7);
	assert.ok(unresolved.length >= 2);
	for (const file of files) assert.ok(file.features.length > 0);
});
