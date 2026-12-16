import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeStatuslineConfig } from "../extensions/feature/statusline/config.ts";
import registerStatusline from "../extensions/feature/statusline/index.ts";

const skip = process.platform === "win32" ? "POSIX shim only" : false;

/**
 * 启动采集去重：footer 先装，轮询的立即拍负责唯一一次启动采集。
 * 用 PATH 前置的 `git` shim 统计子进程调用数（修复前 full 是 6、branch 是 2）。
 */
test("statusline: 启动只采一次 git（full 3 / branch 1 / off 3）", { skip }, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "statusline-startup-"));
	const repo = join(root, "repo");
	const agentDir = join(root, "agent");
	const shimDir = join(root, "bin");
	const logPath = join(root, "git-calls.log");
	mkdirSync(repo, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(shimDir, { recursive: true });

	execFileSync("git", ["init", "-b", "main"], { cwd: repo });
	execFileSync("git", ["config", "user.email", "test@test"], { cwd: repo });
	execFileSync("git", ["config", "user.name", "test"], { cwd: repo });
	writeFileSync(join(repo, "a.txt"), "hi\n");
	execFileSync("git", ["add", "."], { cwd: repo });
	execFileSync("git", ["commit", "-m", "init", "--quiet"], { cwd: repo });

	const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const shim = join(shimDir, "git");
	writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${logPath}"\nexec "${realGit}" "$@"\n`);
	chmodSync(shim, 0o755);

	const previousPath = process.env.PATH;
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PATH = `${shimDir}:${previousPath ?? ""}`;
	process.env.PI_CODING_AGENT_DIR = agentDir;

	t.after(() => {
		process.env.PATH = previousPath;
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		rmSync(root, { recursive: true, force: true });
	});

	const calls = () =>
		readFileSync(logPath, "utf8")
			.split("\n")
			.filter((line) => line.trim().length > 0);

	const runStartup = async (mode: "full" | "branch" | "off") => {
		writeFileSync(logPath, "");
		writeStatuslineConfig({ enabled: true, gitPolling: mode });
		const events = new Map<string, Function>();
		registerStatusline({
			registerCommand: () => {},
			getCommands: () => [],
			getThinkingLevel: () => null,
			on: (name: string, handler: Function) => events.set(name, handler),
		} as any);
		const ctx = {
			mode: "tui",
			hasUI: true,
			cwd: repo,
			thinkingLevel: null,
			getContextUsage: () => undefined,
			model: { id: "test", name: "test", contextWindow: 1_000 },
			sessionManager: {
				getLeafId: () => null,
				getEntry: () => undefined,
				getBranch: () => [],
				getEntries: () => [],
			},
			ui: {
				notify: () => {},
				setFooter: (factory: Function) => {
					factory(
						{ requestRender: () => {} },
						{ fg: (_color: string, text: string) => text },
						{ getExtensionStatuses: () => new Map(), onBranchChange: () => () => {} },
					);
				},
			},
		} as any;
		await events.get("session_start")?.({}, ctx);
		await new Promise((resolve) => setTimeout(resolve, 300));
		await events.get("session_shutdown")?.({}, ctx);
		return calls();
	};

	const full = await runStartup("full");
	assert.equal(full.length, 3, `full 启动应只跑 3 个 git 进程，实际 ${full.join(" | ")}`);

	const branch = await runStartup("branch");
	assert.equal(branch.length, 1, `branch 启动应只跑 1 个 git 进程，实际 ${branch.join(" | ")}`);

	const off = await runStartup("off");
	assert.equal(off.length, 3, `off 启动快照仍是 3 个 git 进程，实际 ${off.join(" | ")}`);
});
