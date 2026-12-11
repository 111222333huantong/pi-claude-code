import assert from "node:assert/strict";
import test from "node:test";
import { gitProbeEnv, gitProbeOptions } from "../extensions/utils/git-exec.ts";

test("gitProbeEnv disables prompts and optional locks without losing the parent env", () => {
	const env = gitProbeEnv({ PATH: "/bin", GIT_DIR: "/tmp/x" });
	assert.equal(env.PATH, "/bin");
	assert.equal(env.GIT_DIR, "/tmp/x");
	assert.equal(env.GIT_OPTIONAL_LOCKS, "0");
	assert.equal(env.GIT_TERMINAL_PROMPT, "0");
});

test("gitProbeOptions force-kills timed-out probes and hides Windows consoles", () => {
	const opts = gitProbeOptions("/repo", 2000);
	assert.equal(opts.cwd, "/repo");
	assert.equal(opts.timeout, 2000);
	assert.equal(opts.killSignal, "SIGKILL");
	assert.equal(opts.windowsHide, true);
	assert.equal((opts.env as NodeJS.ProcessEnv).GIT_OPTIONAL_LOCKS, "0");
});

test("gitProbeOptions forwards an abort signal only when given", () => {
	const controller = new AbortController();
	const opts = gitProbeOptions("/repo", 3000, controller.signal);
	assert.equal(opts.signal, controller.signal);
	assert.equal(gitProbeOptions("/repo", 3000).signal, undefined);
});
