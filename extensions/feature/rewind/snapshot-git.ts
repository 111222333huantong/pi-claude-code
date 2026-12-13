import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	type Stats,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SNAPSHOT_VERSION = 1;
export const MAX_SNAPSHOT_TURNS = 50;
export const MAX_SNAPSHOT_FILE_BYTES = 8 * 1024 * 1024;

const GIT_TIMEOUT_MS = 10_000;
const MAX_GIT_BUFFER = MAX_SNAPSHOT_FILE_BYTES + 1024 * 1024;
const REF_PREFIX = "refs/pi-rewind";

export interface SnapshotFile {
	/** 相对项目 cwd 的路径，统一用 `/`。 */
	path: string;
	/** 捕获时文件是否存在；false 表示这是本回合新建的文件。 */
	existed: boolean;
	size?: number;
	/** 文件内容在 shadow 仓库里的 blob。 */
	sha?: string;
	mode?: "100644" | "100755";
	/** 未捕获原因：directory / symlink / too-large。 */
	skipped?: string;
}

export interface SnapshotTurn {
	entryId: string;
	createdAt: string;
	files: SnapshotFile[];
}

interface SnapshotState {
	version: number;
	turns: SnapshotTurn[];
}

export interface CaptureResult {
	captured: boolean;
	reason?: string;
}

export interface RestoreResult {
	turnFound: boolean;
	restored: string[];
	deleted: string[];
	skipped: string[];
	errors: string[];
}

export interface SnapshotStoreOptions {
	projectCwd: string;
	/** 默认 `~/.pi/agent/rewind`（尊重 PI_CODING_AGENT_DIR）。 */
	root?: string;
	maxTurns?: number;
	maxFileBytes?: number;
	now?: () => Date;
}

/** shadow 仓库根目录：与 Pi 的 agent 目录同源，测试可传 root 覆盖。 */
export function snapshotStoreRoot(): string {
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	return join(agentDir, "rewind");
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function snapshotGitEnv(): NodeJS.ProcessEnv {
	return {
		...process.env,
		GIT_OPTIONAL_LOCKS: "0",
		GIT_TERMINAL_PROMPT: "0",
		GIT_LITERAL_PATHSPECS: "1",
	};
}

/** 跑一次 git，stdout 以 Buffer 返回；超时 SIGKILL，失败抛错。 */
function runGitRaw(gitDir: string, cwd: string, args: string[]): Promise<Buffer> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn("git", ["--git-dir", gitDir, ...args], {
			cwd,
			env: snapshotGitEnv(),
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const chunks: Buffer[] = [];
		let buffered = 0;
		let stderr = "";
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			fn();
		};
		const timer = setTimeout(() => {
			finalize(new Error("git timed out"));
		}, GIT_TIMEOUT_MS);
		const finalize = (error: Error | null, value?: Buffer) => {
			finish(() => {
				if (error) reject(error);
				else resolvePromise(value ?? Buffer.alloc(0));
			});
		};
		child.stdout.on("data", (chunk: Buffer) => {
			buffered += chunk.length;
			if (buffered > MAX_GIT_BUFFER) {
				child.kill("SIGKILL");
				finalize(new Error("git output too large"));
				return;
			}
			chunks.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length < 8192) stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			finalize(error instanceof Error ? error : new Error(String(error)));
		});
		child.on("close", (code) => {
			if (code === 0) finalize(null, Buffer.concat(chunks));
			else finalize(new Error(stderr.trim() || `git exited with ${code}`));
		});
	});
}

/** 每个用户回合一份 baseline：本次交互第一次碰到某文件时把内容存进 shadow git。 */
export class SnapshotStore {
	readonly projectCwd: string;
	readonly dir: string;
	private readonly gitDir: string;
	private readonly statePath: string;
	private readonly maxTurns: number;
	private readonly maxFileBytes: number;
	private readonly now: () => Date;
	private state: SnapshotState | null = null;
	private repoReady = false;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(options: SnapshotStoreOptions) {
		this.projectCwd = resolve(options.projectCwd);
		this.maxTurns = Math.max(1, options.maxTurns ?? MAX_SNAPSHOT_TURNS);
		this.maxFileBytes = Math.max(1, options.maxFileBytes ?? MAX_SNAPSHOT_FILE_BYTES);
		this.now = options.now ?? (() => new Date());
		const root = options.root ?? snapshotStoreRoot();
		const projectKey = createHash("sha1").update(this.projectCwd).digest("hex").slice(0, 16);
		this.dir = join(root, projectKey);
		this.gitDir = join(this.dir, "git");
		this.statePath = join(this.dir, "snapshots.json");
	}

	/** 供 /rewind 菜单判断该回合是否有代码 baseline。 */
	async hasTurn(entryId: string): Promise<boolean> {
		const turn = this.loadState().turns.find((candidate) => candidate.entryId === entryId);
		return turn !== undefined && turn.files.length > 0;
	}

	async captureBeforeTool(
		toolName: string,
		input: unknown,
		entryId: string,
	): Promise<CaptureResult> {
		if (toolName !== "edit" && toolName !== "write") {
			return { captured: false, reason: "unsupported-tool" };
		}
		if (!entryId) return { captured: false, reason: "no-turn" };
		return this.enqueue(async () => this.captureInner(input, entryId));
	}

	async restoreTurn(entryId: string): Promise<RestoreResult> {
		return this.enqueue(async () => this.restoreInner(entryId));
	}

	private async captureInner(input: unknown, entryId: string): Promise<CaptureResult> {
		const rel = this.relativePath(input);
		if (!rel) return { captured: false, reason: "outside-project" };
		const state = this.loadState();
		let turn = state.turns.find((candidate) => candidate.entryId === entryId);
		if (turn?.files.some((file) => file.path === rel)) {
			return { captured: false, reason: "already-captured" };
		}

		const abs = join(this.projectCwd, ...rel.split("/"));
		let stat: Stats | null = null;
		try {
			stat = lstatSync(abs);
		} catch {
			stat = null;
		}

		const file: SnapshotFile = stat ? { path: rel, existed: true } : { path: rel, existed: false };
		if (stat) {
			if (stat.isDirectory()) file.skipped = "directory";
			else if (stat.isSymbolicLink()) file.skipped = "symlink";
			else if (stat.size > this.maxFileBytes) file.skipped = "too-large";
			else {
				await this.ensureRepo();
				const sha = (await this.git(["hash-object", "-w", "--no-filters", "--", abs])).trim();
				if (!/^[0-9a-f]{40,64}$/.test(sha)) {
					throw new Error(`unexpected git hash: ${sha}`);
				}
				file.sha = sha;
				file.size = stat.size;
				file.mode = (stat.mode & 0o111) !== 0 ? "100755" : "100644";
				await this.git(["update-ref", this.refFor(entryId, sha), sha]);
			}
		}

		if (!turn) {
			turn = { entryId, createdAt: this.now().toISOString(), files: [] };
			state.turns.push(turn);
		}
		turn.files.push(file);
		const removed = this.pruneState(state);
		await this.dropTurns(removed);
		this.saveState(state);
		return { captured: true };
	}

	private async restoreInner(entryId: string): Promise<RestoreResult> {
		const result: RestoreResult = {
			turnFound: false,
			restored: [],
			deleted: [],
			skipped: [],
			errors: [],
		};
		const turn = this.loadState().turns.find((candidate) => candidate.entryId === entryId);
		if (!turn) return result;
		result.turnFound = true;

		for (const file of turn.files) {
			const rel = this.safeStoredPath(file.path);
			if (!rel) {
				result.skipped.push(`${file.path}: unsafe path`);
				continue;
			}
			const abs = join(this.projectCwd, ...rel.split("/"));
			if (file.sha) {
				try {
					await this.ensureRepo();
					const content = await this.gitBuffer(["cat-file", "blob", file.sha]);
					mkdirSync(dirname(abs), { recursive: true });
					const tmp = `${abs}.pi-rewind-${process.pid}.tmp`;
					writeFileSync(tmp, content, { mode: file.mode === "100755" ? 0o755 : 0o644 });
					if (file.mode === "100755") chmodSync(tmp, 0o755);
					renameSync(tmp, abs);
					result.restored.push(rel);
				} catch (error) {
					result.errors.push(`${rel}: ${messageOf(error)}`);
				}
				continue;
			}
			if (file.existed) {
				result.skipped.push(`${rel}: ${file.skipped ?? "not captured"}`);
				continue;
			}
			// baseline 时不存在：删掉本回合新建的文件。
			try {
				const stat = lstatSync(abs);
				if (stat.isDirectory()) {
					result.skipped.push(`${rel}: directory`);
				} else {
					rmSync(abs, { force: true });
					result.deleted.push(rel);
				}
			} catch {
				// 已经被删掉，无需处理。
			}
		}
		return result;
	}

	private relativePath(input: unknown): string | null {
		const raw = (input as { path?: unknown } | null | undefined)?.path;
		if (typeof raw !== "string" || raw.length === 0) return null;
		return this.toProjectRelative(resolve(this.projectCwd, raw));
	}

	/** 存盘路径也要过一遍，防止 snapshots.json 被改出越界路径。 */
	private safeStoredPath(path: string): string | null {
		if (!path || isAbsolute(path) || path.includes("\\")) return null;
		const parts = path.split("/");
		if (parts.some((part) => part === "" || part === "." || part === ".." || part === ".git")) {
			return null;
		}
		const abs = resolve(this.projectCwd, ...parts);
		return this.toProjectRelative(abs);
	}

	private toProjectRelative(abs: string): string | null {
		const rel = relative(this.projectCwd, abs);
		if (!rel || isAbsolute(rel)) return null;
		const parts = rel.split(sep);
		if (parts.some((part) => part === "" || part === "." || part === ".." || part === ".git")) {
			return null;
		}
		if (this.isNestedRepo(dirname(abs))) return null;
		return parts.join("/");
	}

	/** 子模块/嵌套仓库交给它自己管，这里跳过。 */
	private isNestedRepo(start: string): boolean {
		const root = this.projectCwd;
		let dir = start;
		for (;;) {
			if (dir === root) return false;
			if (!dir.startsWith(`${root}${sep}`)) return false;
			if (existsSync(join(dir, ".git"))) return true;
			const parent = dirname(dir);
			if (parent === dir) return false;
			dir = parent;
		}
	}

	private loadState(): SnapshotState {
		if (this.state) return this.state;
		try {
			const raw = JSON.parse(readFileSync(this.statePath, "utf8")) as SnapshotState;
			if (raw.version === SNAPSHOT_VERSION && Array.isArray(raw.turns)) this.state = raw;
			else this.state = { version: SNAPSHOT_VERSION, turns: [] };
		} catch {
			this.state = { version: SNAPSHOT_VERSION, turns: [] };
		}
		return this.state;
	}

	private saveState(state: SnapshotState): void {
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		const tmp = `${this.statePath}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
		renameSync(tmp, this.statePath);
	}

	private pruneState(state: SnapshotState): SnapshotTurn[] {
		const removed: SnapshotTurn[] = [];
		while (state.turns.length > this.maxTurns) {
			const turn = state.turns.shift();
			if (turn) removed.push(turn);
		}
		return removed;
	}

	private async dropTurns(turns: SnapshotTurn[]): Promise<void> {
		if (turns.length === 0) return;
		if (!existsSync(join(this.gitDir, "HEAD"))) return;
		for (const turn of turns) {
			const prefix = `${REF_PREFIX}/${this.refKey(turn.entryId)}/`;
			try {
				const out = await this.git(["for-each-ref", "--format=%(refname)", prefix]);
				for (const ref of out.split("\n").map((line) => line.trim())) {
					if (ref) await this.git(["update-ref", "-d", ref]);
				}
			} catch {
				// 引用清理是尽力而为，失败不影响新快照。
			}
		}
		try {
			await this.git(["reflog", "expire", "--expire=now", "--all"]);
		} catch {
			// 忽略。
		}
		try {
			await this.git(["gc", "--prune=now", "--quiet"]);
		} catch {
			// 忽略：磁盘清理失败不影响恢复正确性。
		}
	}

	private async ensureRepo(): Promise<void> {
		if (this.repoReady) return;
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		if (!existsSync(join(this.gitDir, "HEAD"))) {
			await new Promise<void>((resolvePromise, reject) => {
				const child = spawn("git", ["init", "--bare", "--quiet", this.gitDir], {
					cwd: this.projectCwd,
					env: snapshotGitEnv(),
					windowsHide: true,
					stdio: ["ignore", "ignore", "pipe"],
				});
				let stderr = "";
				let settled = false;
				const timer = setTimeout(() => {
					if (settled) return;
					settled = true;
					child.kill("SIGKILL");
					reject(new Error("git init timed out"));
				}, GIT_TIMEOUT_MS);
				child.stderr.on("data", (chunk: Buffer) => {
					if (stderr.length < 8192) stderr += chunk.toString("utf8");
				});
				child.on("error", (error) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					reject(error instanceof Error ? error : new Error(String(error)));
				});
				child.on("close", (code) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					if (code === 0) resolvePromise();
					else reject(new Error(stderr.trim() || `git init exited with ${code}`));
				});
			});
		}
		this.repoReady = true;
	}

	private refKey(entryId: string): string {
		return `t-${createHash("sha1").update(entryId).digest("hex").slice(0, 20)}`;
	}

	private refFor(entryId: string, sha: string): string {
		return `${REF_PREFIX}/${this.refKey(entryId)}/${sha}`;
	}

	private git(args: string[]): Promise<string> {
		return runGitRaw(this.gitDir, this.projectCwd, args).then((buffer) => buffer.toString("utf8"));
	}

	private gitBuffer(args: string[]): Promise<Buffer> {
		return runGitRaw(this.gitDir, this.projectCwd, args);
	}

	private enqueue<T>(operation: () => Promise<T>): Promise<T> {
		const run = this.queue.then(operation, operation);
		this.queue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}
}

export function createSnapshotStore(options: SnapshotStoreOptions): SnapshotStore {
	return new SnapshotStore(options);
}
