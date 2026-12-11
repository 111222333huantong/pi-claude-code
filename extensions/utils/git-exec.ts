import type { ExecFileOptionsWithStringEncoding } from "node:child_process";

/**
 * Footer/statusline git probes must never prompt or take the optional index lock.
 * Without this, `git status` writes `.git/index.lock` and can block the user's own git.
 */
const GIT_ENV_PATCH = {
	GIT_OPTIONAL_LOCKS: "0",
	GIT_TERMINAL_PROMPT: "0",
} as const;

export function gitProbeEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return { ...base, ...GIT_ENV_PATCH };
}

/**
 * SIGKILL is deliberate: on Windows the default SIGTERM does not always reap the
 * child, which is upstream pi-cc-extensions #115 (git processes piling up after a
 * timed-out probe). Node maps SIGKILL to TerminateProcess there.
 */
export function gitProbeOptions(
	cwd: string,
	timeout: number,
	signal?: AbortSignal,
): ExecFileOptionsWithStringEncoding {
	return {
		cwd,
		timeout,
		killSignal: "SIGKILL",
		windowsHide: true,
		maxBuffer: 16 * 1024 * 1024,
		env: gitProbeEnv(),
		encoding: "utf8",
		...(signal ? { signal } : {}),
	};
}
