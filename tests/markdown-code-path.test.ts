import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import { looksLikePath, resolvePathUrl } from "../extensions/renderer/markdown-enhance.ts";

test("./path 形式识别", () => {
	assert.equal(looksLikePath("./src/foo.ts"), true);
	assert.equal(looksLikePath("../bar/baz.ts"), true);
	assert.equal(looksLikePath("~/documents/file.txt"), true);
	assert.equal(looksLikePath("/absolute/path.ts"), true);
});

test("常见文件名识别", () => {
	assert.equal(looksLikePath("README"), true);
	assert.equal(looksLikePath("README.md"), true);
	assert.equal(looksLikePath("package.json"), true);
	assert.equal(looksLikePath("Makefile"), true);
});

test("非路径不识别", () => {
	assert.equal(looksLikePath("foo.ts"), false); // 相对无 ./ 前缀
	assert.equal(looksLikePath("npm install"), false); // 有空格
	assert.equal(looksLikePath("hello world"), false);
	assert.equal(looksLikePath(""), false);
	assert.equal(looksLikePath("//comment"), false);
});

test("resolvePathUrl 验证文件存在", () => {
	const dir = resolve(tmpdir(), `pi-md-test-${Date.now()}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(resolve(dir, "exists.ts"), "// test");
	try {
		const url = resolvePathUrl("./exists.ts", dir);
		assert.ok(url?.startsWith("file://"));
		assert.ok(url?.includes("exists.ts"));
		assert.equal(resolvePathUrl("./missing.ts", dir), undefined);
	} finally {
		rmSync(dir, { recursive: true });
	}
});
