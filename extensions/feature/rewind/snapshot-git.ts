import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	closeSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	type Stats,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SNAPSHOT_VERSION = 2;
export const MAX_SNAPSHOT_TURNS = 50;
export const MAX_SNAPSHOT_FILE_BYTES = 8 * 1024 * 1024;

const GIT_TIMEOUT_MS = 10_000;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_STALE_MS = 30_000;
const MAX_GIT_BUFFER = MAX_SNAPSHOT_FILE_BYTES + 1024 * 1024;
const REF_PREFIX = "refs/pi-rewind";
/** 后台维护最小间隔：避免每淘汰一个回合就跑一次 gc。 */
const MAINTENANCE_MIN_INTERVAL_MS = 30_000;
/** 淘汰后先等一小段空闲再维护，避免与后续捕获抢项目锁。 */
const MAINTENANCE_DELAY_MS = 2_000;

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
	/** 写成功后文件内容的 blob；undefined 表示状态未知（旧快照或工具失败）。 */
	afterSha?: string;
	/** 工具失败且本回合没有成功写入；不能据此认定文件已改变。 */
	failed?: boolean;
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
	conflicts: string[];
	unchanged: string[];
	errors: string[];
	/** 恢复前把待改文件的当前内容复制的备份目录；没有改动时为空。 */
	backupPath?: string;
}

export type RestoreAction = "restore" | "delete" | "unchanged" | "skip" | "conflict";

export interface RestorePlanEntry {
	path: string;
	action: RestoreAction;
	/** 目标基线取自哪个回合（第一次触碰）。 */
	baselineEntryId?: string;
	reason?: string;
	/** 基线 blob（action=restore）。 */
	sha?: string;
	mode?: "100644" | "100755";
}

export interface RestorePlan {
	/** 区间内找到快照的回合数。 */
	turns: number;
	files: RestorePlanEntry[];
	/** 需要真正写入或删除的条目。 */
	pending: number;
	conflicts: number;
	skipped: number;
	unchanged: number;
	/** 旧快照没有写后指纹、按基线恢复但状态未知的条目。 */
	unknown: number;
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

function restoreEntry(path: string, file: SnapshotFile, baselineEntryId: string): RestorePlanEntry {
	return { path, action: "restore", baselineEntryId, sha: file.sha, mode: file.mode };
}

function conflictEntry(path: string): RestorePlanEntry {
	return { path, action: "conflict", reason: "changed outside tracked edits" };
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
function runGitRaw(gitDir: string, cwd: string, args: string[], input?: string): Promise<Buffer> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn("git", ["--git-dir", gitDir, ...args], {
			cwd,
			env: snapshotGitEnv(),
			windowsHide: true,
			stdio: ["pipe", "pipe", "pipe"],
		});
		// 一律关闭 stdin：不读 stdin 的命令忽略它，读 stdin 的命令能拿到 EOF。
		// git 提前退出会 EPIPE：错误由 close 分支统一报告。
		child.stdin?.on("error", () => undefined);
		child.stdin?.end(input ?? "");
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
			// 与 git init 分支一致：先杀子进程再 reject，避免超时后残留 git 进程。
			child.kill("SIGKILL");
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
	private repoReady = false;
	private queue: Promise<unknown> = Promise.resolve();
	private maintenance: Promise<void> | null = null;
	private maintenanceTimer: NodeJS.Timeout | null = null;
	private maintenanceQueued = false;
	private lastMaintenanceAt = 0;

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

	/** 供 /rewind 菜单判断这些回合（当前分支区间）里是否有代码 baseline。 */
	async hasTurn(entryId: string): Promise<boolean> {
		return this.hasTurns([entryId]);
	}

	async hasTurns(entryIds: readonly string[]): Promise<boolean> {
		const wanted = new Set(entryIds);
		return this.loadState().turns.some((turn) => wanted.has(turn.entryId) && turn.files.length > 0);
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
		return this.enqueue(async () => this.withLock(() => this.captureInner(input, entryId)));
	}

	async restoreTurn(entryId: string): Promise<RestoreResult> {
		return this.restoreRange([entryId]);
	}

	/** 按当前分支的历史区间恢复：entryIds 必须是从目标回合到叶子的分支顺序。 */
	async restoreRange(entryIds: readonly string[]): Promise<RestoreResult> {
		return this.enqueue(async () => this.withLock(() => this.restoreRangeInner(entryIds)));
	}

	async planRestore(entryIds: readonly string[]): Promise<RestorePlan> {
		return this.enqueue(async () => this.planInner(entryIds));
	}

	/** 工具成功后记录内容指纹，用来识别之后的手动修改、Shell 修改或其他进程写入。 */
	async recordAfterTool(
		toolName: string,
		input: unknown,
		entryId: string,
		isError: boolean,
	): Promise<void> {
		if (toolName !== "edit" && toolName !== "write") return;
		if (!entryId) return;
		return this.enqueue(async () =>
			this.withLock(() => this.recordAfterInner(input, entryId, isError)),
		);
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
		await this.dropTurnRefs(removed);
		this.saveState(state);
		if (removed.length > 0) this.scheduleMaintenance();
		return { captured: true };
	}

	private async recordAfterInner(input: unknown, entryId: string, isError: boolean): Promise<void> {
		const rel = this.relativePath(input);
		if (!rel) return;
		const state = this.loadState();
		const turn = state.turns.find((candidate) => candidate.entryId === entryId);
		const file = turn?.files.find((candidate) => candidate.path === rel);
		if (!turn || !file) return;
		if (isError) {
			// 失败/取消：之前没有成功指纹就标记未确认，恢复时不能当成已改变。
			if (file.afterSha === undefined) file.failed = true;
			this.saveState(state);
			return;
		}
		const abs = join(this.projectCwd, ...rel.split("/"));
		const sha = await this.hashWorkingFile(abs);
		if (!sha) {
			// 工具声称成功但文件不可读（目录/符号链接/已删除）：状态未知。
			if (file.afterSha === undefined) file.failed = false;
			this.saveState(state);
			return;
		}
		file.afterSha = sha;
		file.failed = false;
		this.saveState(state);
	}

	/** 工作区文件内容的 blob sha；不存在、不是普通文件或超限时返回 null。 */
	private async hashWorkingFile(abs: string): Promise<string | null> {
		let stat: Stats;
		try {
			stat = lstatSync(abs);
		} catch {
			return null;
		}
		if (!stat.isFile() || stat.size > this.maxFileBytes) return null;
		await this.ensureRepo();
		// 只算指纹，不写 blob、不建 ref：写后指纹只用于字符串比对，避免 refs/blob 无限累积。
		const sha = (await this.git(["hash-object", "--no-filters", "--", abs])).trim();
		return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
	}

	private async planInner(entryIds: readonly string[]): Promise<RestorePlan> {
		const plan: RestorePlan = {
			turns: 0,
			files: [],
			pending: 0,
			conflicts: 0,
			skipped: 0,
			unchanged: 0,
			unknown: 0,
		};
		const turnsById = new Map(this.loadState().turns.map((turn) => [turn.entryId, turn]));
		const groups = new Map<
			string,
			{
				first: SnapshotFile;
				baselineEntryId: string;
				successSha?: string;
				anyFailed: boolean;
			}
		>();
		const order: string[] = [];
		for (const entryId of entryIds) {
			const turn = turnsById.get(entryId);
			if (!turn) continue;
			plan.turns++;
			for (const file of turn.files) {
				const group = groups.get(file.path);
				if (!group) {
					groups.set(file.path, {
						first: file,
						baselineEntryId: entryId,
						successSha: file.afterSha,
						anyFailed: file.failed === true,
					});
					order.push(file.path);
					continue;
				}
				if (file.afterSha !== undefined) group.successSha = file.afterSha;
				if (file.failed) group.anyFailed = true;
			}
		}

		for (const path of order) {
			const group = groups.get(path);
			if (!group) continue;
			const rel = this.safeStoredPath(path);
			if (!rel) {
				plan.files.push({ path, action: "skip", reason: "unsafe path" });
				plan.skipped++;
				continue;
			}
			const first = group.first;
			const abs = join(this.projectCwd, ...rel.split("/"));
			const current = await this.hashWorkingFile(abs);

			if (first.sha) {
				if (current === first.sha) {
					plan.files.push({ path: rel, action: "unchanged" });
					plan.unchanged++;
					continue;
				}
				if (group.successSha !== undefined) {
					if (current === group.successSha) {
						plan.files.push(restoreEntry(rel, first, group.baselineEntryId));
						plan.pending++;
					} else {
						plan.files.push(conflictEntry(rel));
						plan.conflicts++;
					}
					continue;
				}
				if (group.anyFailed) {
					plan.files.push({
						path: rel,
						action: "conflict",
						reason: "tool failed; state unconfirmed",
					});
					plan.conflicts++;
					continue;
				}
				// 旧快照没有写后指纹：目标基线仍可恢复，但状态未知。
				plan.files.push({
					...restoreEntry(rel, first, group.baselineEntryId),
					reason: "state unknown",
				});
				plan.unknown++;
				plan.pending++;
				continue;
			}
			if (first.existed) {
				plan.files.push({ path: rel, action: "skip", reason: first.skipped ?? "not captured" });
				plan.skipped++;
				continue;
			}
			// baseline 不存在：文件是区间内新建的。
			if (current === null) {
				plan.files.push({ path: rel, action: "unchanged" });
				plan.unchanged++;
				continue;
			}
			if (group.successSha !== undefined) {
				if (current === group.successSha) {
					plan.files.push({
						path: rel,
						action: "delete",
						baselineEntryId: group.baselineEntryId,
					});
					plan.pending++;
				} else {
					plan.files.push(conflictEntry(rel));
					plan.conflicts++;
				}
				continue;
			}
			plan.files.push({
				path: rel,
				action: "skip",
				reason: group.anyFailed ? "tool failed; state unconfirmed" : "state unknown",
			});
			plan.skipped++;
		}
		return plan;
	}

	private async restoreRangeInner(entryIds: readonly string[]): Promise<RestoreResult> {
		const result: RestoreResult = {
			turnFound: false,
			restored: [],
			deleted: [],
			skipped: [],
			conflicts: [],
			unchanged: [],
			errors: [],
		};
		const plan = await this.planInner(entryIds);
		result.turnFound = plan.turns > 0;

		// 恢复前先留反向备份；备份失败就不动任何文件。
		const pending = plan.files.filter(
			(file) => file.action === "restore" || file.action === "delete",
		);
		if (pending.length > 0) {
			try {
				result.backupPath = this.writeBackup(pending);
			} catch (error) {
				result.errors.push(`backup: ${messageOf(error)}`);
				return result;
			}
		}

		for (const file of plan.files) {
			if (file.action === "unchanged") {
				result.unchanged.push(file.path);
				continue;
			}
			if (file.action === "conflict") {
				result.conflicts.push(`${file.path}: ${file.reason ?? "conflict"}`);
				continue;
			}
			if (file.action === "skip") {
				result.skipped.push(`${file.path}: ${file.reason ?? "skipped"}`);
				continue;
			}
			const rel = this.safeStoredPath(file.path);
			if (!rel) {
				result.skipped.push(`${file.path}: unsafe path`);
				continue;
			}
			const abs = join(this.projectCwd, ...rel.split("/"));
			if (file.action === "restore") {
				if (!file.sha) {
					result.errors.push(`${rel}: missing baseline`);
					continue;
				}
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
			// delete：baseline 时不存在，且当前内容与最后一次成功写入一致。
			try {
				const stat = lstatSync(abs);
				if (stat.isDirectory()) {
					result.skipped.push(`${rel}: directory`);
					continue;
				}
				rmSync(abs, { force: true });
				result.deleted.push(rel);
			} catch {
				result.unchanged.push(rel);
			}
		}
		return result;
	}

	/** 恢复前把待改文件的当前内容复制到 backups/<timestamp>，返回目录。 */
	private writeBackup(entries: readonly RestorePlanEntry[]): string {
		const backupsDir = join(this.dir, "backups");
		this.pruneBackups(backupsDir);
		const stamp = this.now().toISOString().replace(/[:.]/g, "-");
		const suffix = Math.random().toString(36).slice(2, 8);
		const dir = join(backupsDir, `${stamp}-${process.pid}-${suffix}`);
		mkdirSync(dir, { recursive: true });
		const manifest: Array<{ path: string; existed: boolean }> = [];
		for (const entry of entries) {
			const rel = this.safeStoredPath(entry.path);
			if (!rel) continue;
			const abs = join(this.projectCwd, ...rel.split("/"));
			let stat: Stats | null = null;
			try {
				stat = lstatSync(abs);
			} catch {
				stat = null;
			}
			if (!stat?.isFile() || stat.size > this.maxFileBytes) {
				manifest.push({ path: rel, existed: false });
				continue;
			}
			const target = join(dir, "files", ...rel.split("/"));
			mkdirSync(dirname(target), { recursive: true });
			copyFileSync(abs, target);
			manifest.push({ path: rel, existed: true });
		}
		writeFileSync(join(dir, "manifest.json"), JSON.stringify({ files: manifest }, null, "\t"));
		return dir;
	}

	/** 每个项目只保留最近 10 份反向备份。 */
	private pruneBackups(backupsDir: string): void {
		if (!existsSync(backupsDir)) return;
		let names: string[];
		try {
			names = readdirSync(backupsDir).sort();
		} catch {
			return;
		}
		for (const name of names.slice(0, Math.max(0, names.length - 10))) {
			rmSync(join(backupsDir, name), { recursive: true, force: true });
		}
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

	/** 每次都从磁盘读，绝不复用实例缓存：多个会话/进程共享同一索引文件。 */
	private loadState(): SnapshotState {
		try {
			const raw = JSON.parse(readFileSync(this.statePath, "utf8")) as SnapshotState;
			if ((raw.version === 1 || raw.version === SNAPSHOT_VERSION) && Array.isArray(raw.turns)) {
				// v1 没有写后指纹：保留数据，恢复时按状态未知处理。
				return { version: SNAPSHOT_VERSION, turns: raw.turns };
			}
		} catch {
			// 首次运行或文件损坏：按空索引处理。
		}
		return { version: SNAPSHOT_VERSION, turns: [] };
	}

	/** 项目级互斥：写索引/建引用期间挡住其他 Store 和其他进程。 */
	private async withLock<T>(fn: () => Promise<T> | T): Promise<T> {
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		const lockPath = join(this.dir, "state.lock");
		const deadline = Date.now() + LOCK_TIMEOUT_MS;
		let fd: number | null = null;
		while (fd === null) {
			try {
				fd = openSync(lockPath, "wx", 0o600);
				writeFileSync(fd, `${process.pid}\n`);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				try {
					const info = statSync(lockPath);
					if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
						// 持锁进程异常退出留下的锁：超过阈值后回收。
						unlinkSync(lockPath);
						continue;
					}
				} catch {
					continue;
				}
				if (Date.now() > deadline) {
					throw new Error(`rewind state lock timed out: ${lockPath}`);
				}
				await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
			}
		}
		try {
			return await fn();
		} finally {
			closeSync(fd);
			try {
				unlinkSync(lockPath);
			} catch {
				// 已被回收/删除：忽略。
			}
		}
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

	/**
	 * 只删过期回合的引用：必须在捕获的锁内完成，避免刚写入的 blob 失去引用。
	 * `reflog expire` 和 `gc` 交给后台维护，不进入工具等待链路。
	 */
	private async dropTurnRefs(turns: SnapshotTurn[]): Promise<void> {
		if (turns.length === 0) return;
		if (!existsSync(join(this.gitDir, "HEAD"))) return;
		const refs: string[] = [];
		for (const turn of turns) {
			for (const file of turn.files) {
				if (file.sha) refs.push(this.refFor(turn.entryId, file.sha));
			}
		}
		if (refs.length === 0) return;
		try {
			// 一次事务删完：每个引用一次进程会把淘汰回合的延迟放大到数十毫秒。
			await this.gitWithInput(
				["update-ref", "--stdin"],
				refs.map((ref) => `delete ${ref}\n`).join(""),
			);
		} catch {
			// 引用清理是尽力而为，失败不影响新快照。
		}
	}

	/** 等待后台维护结束（测试与诊断用；正常调用方不依赖）。 */
	async flushMaintenance(): Promise<void> {
		if (this.maintenanceTimer) {
			clearTimeout(this.maintenanceTimer);
			this.maintenanceTimer = null;
		}
		if (this.maintenance) {
			this.maintenanceQueued = true;
		} else {
			this.maintenance = this.runMaintenanceLoop();
		}
		await this.maintenance;
	}

	/**
	 * 后台维护：同一实例同时最多一个任务，期间的新请求合并成一次补跑。
	 * 失败只影响磁盘回收，不影响快照正确性；下次捕获会再次排队。
	 */
	private scheduleMaintenance(): void {
		if (this.maintenanceTimer) return;
		// 合并连续淘汰：先等一小段空闲，gc 不与紧接着的捕获抢项目锁。
		this.maintenanceTimer = setTimeout(() => {
			this.maintenanceTimer = null;
			if (this.maintenance) {
				this.maintenanceQueued = true;
				return;
			}
			this.maintenance = this.runMaintenanceLoop();
		}, MAINTENANCE_DELAY_MS);
		this.maintenanceTimer.unref();
	}

	private async runMaintenanceLoop(): Promise<void> {
		try {
			for (;;) {
				this.maintenanceQueued = false;
				try {
					// 与捕获共用项目锁：`gc --prune=now` 不能与写入并发。
					await this.enqueue(() => this.withLock(() => this.runMaintenance()));
				} catch {
					return;
				}
				if (!this.maintenanceQueued) return;
			}
		} finally {
			this.maintenance = null;
		}
	}

	private async runMaintenance(): Promise<void> {
		const at = this.now().getTime();
		if (at - this.lastMaintenanceAt < MAINTENANCE_MIN_INTERVAL_MS) return;
		if (!existsSync(join(this.gitDir, "HEAD"))) return;
		this.lastMaintenanceAt = at;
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

	private gitWithInput(args: string[], input: string): Promise<string> {
		return runGitRaw(this.gitDir, this.projectCwd, args, input).then((buffer) =>
			buffer.toString("utf8"),
		);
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
