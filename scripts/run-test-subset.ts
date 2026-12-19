/**
 * 按名单跑测试子集（Windows CI 用）：
 *   node scripts/run-test-subset.ts [tests/windows-subset.json]
 *
 * 名单只收不依赖 POSIX shell / git / 符号链接 / 真实 HOME 的纯逻辑测试。
 * 新增用例先在 windows-latest 上确认通过，再加进名单。
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = process.argv[2] ?? join(root, "tests/windows-subset.json");
const files = JSON.parse(readFileSync(manifestPath, "utf8")) as string[];
if (!Array.isArray(files) || files.length === 0) {
	console.error(`名单为空或格式错误：${manifestPath}`);
	process.exit(2);
}
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", cwd: root });
process.exit(result.status ?? 1);
