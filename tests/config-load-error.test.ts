import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/**
 * 回归：`loadConfig()` 在模块求值时就会写 `lastConfigLoadError`，
 * 该变量若声明在 `config` 之后会落进 TDZ，赋值抛错被外层 catch 吞掉，
 * 损坏配置的启动警告永远拿不到。
 */
test("config: 损坏 JSON 回退默认值，加载警告只消费一次", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-config-load-"));
	try {
		writeFileSync(join(dir, "pi-cc-extensions.json"), "{ this is not json");
		const configUrl = new URL("../extensions/config/config.ts", import.meta.url).href;
		const script = [
			`const mod = await import(${JSON.stringify(configUrl)});`,
			"console.log(JSON.stringify({",
			"  first: mod.consumeConfigLoadError(),",
			"  second: mod.consumeConfigLoadError(),",
			"  mode: mod.config.mode,",
			"}));",
		].join("\n");
		// config 是模块级单例，必须在干净的模块图里加载损坏配置。
		const output = execFileSync(
			process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", script],
			{ env: { ...process.env, PI_CODING_AGENT_DIR: dir }, encoding: "utf8" },
		);
		const lastLine = output.trim().split("\n").at(-1) ?? "{}";
		const result = JSON.parse(lastLine) as {
			first: string | null;
			second: string | null;
			mode: string;
		};
		assert.ok(result.first, "损坏配置必须产出加载警告");
		assert.match(result.first, /pi-cc-extensions\.json/);
		assert.match(result.first, /无法解析/);
		assert.equal(result.second, null, "消费后必须清空，避免每次渲染重复提示");
		assert.equal(result.mode, "on", "损坏配置回退默认 on");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
