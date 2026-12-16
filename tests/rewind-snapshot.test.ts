import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
	createSnapshotStore,
	type RestoreResult,
} from "../extensions/feature/rewind/snapshot-git.ts";

interface TempProject {
	root: string;
	project: string;
	cleanup: () => void;
}

function tempProject(): TempProject {
	const root = mkdtempSync(join(tmpdir(), "pi-rewind-snap-"));
	const project = join(root, "project");
	mkdirSync(project);
	return { root, project, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function storeFor(env: TempProject, options: { maxTurns?: number; maxFileBytes?: number } = {}) {
	return createSnapshotStore({
		projectCwd: env.project,
		root: join(env.root, "store"),
		...options,
	});
}

function assertRestore(result: RestoreResult) {
	assert.equal(result.errors.length, 0, result.errors.join("; "));
}

test("capture restores an existing file to its pre-edit content", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		writeFileSync(file, "before");
		const store = storeFor(env);
		assert.deepEqual(await store.captureBeforeTool("edit", { path: "a.txt" }, "u1"), {
			captured: true,
		});
		writeFileSync(file, "after");
		const restore = await store.restoreTurn("u1");
		assert.equal(restore.turnFound, true);
		assert.deepEqual(restore.restored, ["a.txt"]);
		assert.deepEqual(restore.deleted, []);
		assertRestore(restore);
		assert.equal(readFileSync(file, "utf8"), "before");
	} finally {
		env.cleanup();
	}
});

test("capture of an absent file restores by deleting it", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "new.txt");
		const store = storeFor(env);
		assert.equal(
			(await store.captureBeforeTool("write", { path: "new.txt" }, "u1")).captured,
			true,
		);
		writeFileSync(file, "created");
		await store.recordAfterTool("write", { path: "new.txt" }, "u1", false);
		const restore = await store.restoreTurn("u1");
		assert.deepEqual(restore.deleted, ["new.txt"]);
		assert.equal(existsSync(file), false);
	} finally {
		env.cleanup();
	}
});

test("only the first touch of a file in a turn is captured", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		writeFileSync(file, "one");
		const store = storeFor(env);
		await store.captureBeforeTool("edit", { path: "a.txt" }, "u1");
		writeFileSync(file, "two");
		assert.deepEqual(await store.captureBeforeTool("edit", { path: "a.txt" }, "u1"), {
			captured: false,
			reason: "already-captured",
		});
		writeFileSync(file, "three");
		await store.restoreTurn("u1");
		assert.equal(readFileSync(file, "utf8"), "one");
	} finally {
		env.cleanup();
	}
});

test("paths outside the project and inside nested repos are skipped", async () => {
	const env = tempProject();
	try {
		const store = storeFor(env);
		assert.equal(
			(await store.captureBeforeTool("edit", { path: "../escape.txt" }, "u1")).captured,
			false,
		);
		mkdirSync(join(env.project, "nested", ".git"), { recursive: true });
		writeFileSync(join(env.project, "nested", "x.txt"), "x");
		assert.equal(
			(await store.captureBeforeTool("edit", { path: "nested/x.txt" }, "u1")).reason,
			"outside-project",
		);
	} finally {
		env.cleanup();
	}
});

test("files over the size cap are recorded as skipped", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "big.txt");
		writeFileSync(file, "123456");
		const store = storeFor(env, { maxFileBytes: 4 });
		assert.equal((await store.captureBeforeTool("edit", { path: "big.txt" }, "u1")).captured, true);
		const restore = await store.restoreTurn("u1");
		assert.equal(restore.restored.length, 0);
		assert.equal(restore.skipped.length, 1);
		assert.equal(readFileSync(file, "utf8"), "123456");
	} finally {
		env.cleanup();
	}
});

test("symlinks are recorded as skipped instead of dereferenced", async () => {
	if (process.platform === "win32") return;
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a");
		symlinkSync("a.txt", join(env.project, "link"));
		const store = storeFor(env);
		assert.equal((await store.captureBeforeTool("edit", { path: "link" }, "u1")).captured, true);
		const restore = await store.restoreTurn("u1");
		assert.equal(restore.skipped.length, 1);
		assert.equal(existsSync(join(env.project, "link")), true);
	} finally {
		env.cleanup();
	}
});

test("retention keeps the newest turns only", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "v1");
		const store = storeFor(env, { maxTurns: 2 });
		for (const [index, entryId] of ["u1", "u2", "u3"].entries()) {
			writeFileSync(join(env.project, "a.txt"), `v${index + 1}`);
			await store.captureBeforeTool("edit", { path: "a.txt" }, entryId);
		}
		assert.equal(await store.hasTurn("u1"), false);
		assert.equal(await store.hasTurn("u3"), true);
		assert.equal((await store.restoreTurn("u1")).turnFound, false);
	} finally {
		env.cleanup();
	}
});

test("maintenance: 过期引用在捕获内删除，GC 走后台并可等待", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		const store = storeFor(env, { maxTurns: 2 });
		writeFileSync(file, "v1");
		await store.captureBeforeTool("edit", { path: "a.txt" }, "u1");
		const state = JSON.parse(readFileSync(join(store.dir, "snapshots.json"), "utf8")) as {
			turns: { files: { sha?: string }[] }[];
		};
		const firstSha = state.turns[0]?.files[0]?.sha ?? "";
		assert.match(firstSha, /^[0-9a-f]{40,64}$/);

		writeFileSync(file, "v2");
		await store.captureBeforeTool("edit", { path: "a.txt" }, "u2");
		writeFileSync(file, "v3");
		await store.captureBeforeTool("edit", { path: "a.txt" }, "u3");

		const gitDir = join(store.dir, "git");
		const refs = execFileSync(
			"git",
			["--git-dir", gitDir, "for-each-ref", "--format=%(refname)", "refs/pi-rewind"],
			{ encoding: "utf8" },
		)
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean);
		assert.equal(refs.length, 2, "淘汰回合的引用应在捕获内同步删除");
		assert.equal(await store.hasTurn("u1"), false);

		await store.flushMaintenance();
		assert.throws(
			() =>
				execFileSync("git", ["--git-dir", gitDir, "cat-file", "-e", firstSha], { stdio: "ignore" }),
			"后台维护应回收已淘汰回合的 blob",
		);
	} finally {
		env.cleanup();
	}
});

test("capturing does not touch the project git metadata", async () => {
	const env = tempProject();
	try {
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", env.project, ...args], { encoding: "utf8" });
		git("init", "-q");
		git("config", "user.email", "t@example.com");
		git("config", "user.name", "t");
		const file = join(env.project, "a.txt");
		writeFileSync(file, "before");
		git("add", ".");
		git("commit", "-qm", "base");
		const head = git("rev-parse", "HEAD").trim();

		const store = storeFor(env);
		await store.captureBeforeTool("edit", { path: "a.txt" }, "u1");
		writeFileSync(file, "changed");
		const restore = await store.restoreTurn("u1");
		assertRestore(restore);
		assert.equal(readFileSync(file, "utf8"), "before");
		assert.equal(git("rev-parse", "HEAD").trim(), head);
		assert.equal(existsSync(join(env.project, ".git", "index.lock")), false);
	} finally {
		env.cleanup();
	}
});

test("mobile project without git also restores", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		writeFileSync(file, "before");
		assert.equal(existsSync(join(env.project, ".git")), false);
		const store = storeFor(env);
		await store.captureBeforeTool("edit", { path: "a.txt" }, "u1");
		writeFileSync(file, "after");
		const restore = await store.restoreTurn("u1");
		assertRestore(restore);
		assert.equal(readFileSync(file, "utf8"), "before");
	} finally {
		env.cleanup();
	}
});

async function successfulWrite(
	store: ReturnType<typeof storeFor>,
	project: string,
	rel: string,
	entryId: string,
	content: string,
	tool: "edit" | "write" = "edit",
): Promise<void> {
	await store.captureBeforeTool(tool, { path: rel }, entryId);
	writeFileSync(join(project, rel), content);
	await store.recordAfterTool(tool, { path: rel }, entryId, false);
}

test("restores files changed across turns to their pre-range baseline", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a0");
		writeFileSync(join(env.project, "b.txt"), "b0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		await successfulWrite(store, env.project, "b.txt", "u2", "b2");
		const plan = await store.planRestore(["u1", "u2"]);
		assert.equal(plan.turns, 2);
		assert.equal(plan.pending, 2);
		const restore = await store.restoreRange(["u1", "u2"]);
		assert.deepEqual(restore.restored.slice().sort(), ["a.txt", "b.txt"]);
		assert.equal(readFileSync(join(env.project, "a.txt"), "utf8"), "a0");
		assert.equal(readFileSync(join(env.project, "b.txt"), "utf8"), "b0");
	} finally {
		env.cleanup();
	}
});

test("a path touched in several turns restores the first baseline once", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		await successfulWrite(store, env.project, "a.txt", "u2", "a2");
		const plan = await store.planRestore(["u1", "u2"]);
		assert.equal(plan.files.length, 1);
		const restore = await store.restoreRange(["u1", "u2"]);
		assert.deepEqual(restore.restored, ["a.txt"]);
		assert.equal(readFileSync(join(env.project, "a.txt"), "utf8"), "a0");
	} finally {
		env.cleanup();
	}
});

test("a file created and later edited in the range is removed", async () => {
	const env = tempProject();
	try {
		const store = storeFor(env);
		await successfulWrite(store, env.project, "new.txt", "u1", "v1", "write");
		await successfulWrite(store, env.project, "new.txt", "u2", "v2");
		const restore = await store.restoreRange(["u1", "u2"]);
		assert.deepEqual(restore.deleted, ["new.txt"]);
		assert.equal(existsSync(join(env.project, "new.txt")), false);
	} finally {
		env.cleanup();
	}
});

test("a range starting from a later turn keeps earlier changes", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		await successfulWrite(store, env.project, "a.txt", "u2", "a2");
		const restore = await store.restoreRange(["u2"]);
		assert.deepEqual(restore.restored, ["a.txt"]);
		assert.equal(readFileSync(join(env.project, "a.txt"), "utf8"), "a1");
	} finally {
		env.cleanup();
	}
});

test("external edits after the tracked write are reported as conflicts", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		writeFileSync(join(env.project, "a.txt"), "manual");
		const plan = await store.planRestore(["u1"]);
		assert.equal(plan.conflicts, 1);
		const restore = await store.restoreRange(["u1"]);
		assert.equal(restore.restored.length, 0);
		assert.equal(restore.conflicts.length, 1);
		assert.equal(readFileSync(join(env.project, "a.txt"), "utf8"), "manual");
	} finally {
		env.cleanup();
	}
});

test("turns outside the selected branch range are ignored", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "x.txt"), "x0");
		writeFileSync(join(env.project, "y.txt"), "y0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "y.txt", "u1", "y1");
		await successfulWrite(store, env.project, "x.txt", "u2a", "x9");
		await successfulWrite(store, env.project, "y.txt", "u2b", "y2");
		const restore = await store.restoreRange(["u1", "u2b"]);
		assert.deepEqual(restore.restored, ["y.txt"]);
		assert.equal(readFileSync(join(env.project, "y.txt"), "utf8"), "y0");
		assert.equal(readFileSync(join(env.project, "x.txt"), "utf8"), "x9");
	} finally {
		env.cleanup();
	}
});

test("a failed tool call without a successful write is not treated as a change", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "new.txt");
		const store = storeFor(env);
		await store.captureBeforeTool("write", { path: "new.txt" }, "u1");
		writeFileSync(file, "manual");
		await store.recordAfterTool("write", { path: "new.txt" }, "u1", true);
		const plan = await store.planRestore(["u1"]);
		assert.equal(plan.skipped, 1);
		const restore = await store.restoreRange(["u1"]);
		assert.deepEqual(restore.deleted, []);
		assert.equal(existsSync(file), true);
	} finally {
		env.cleanup();
	}
});

test("v1 snapshots without fingerprints still restore as unknown state", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		writeFileSync(file, "a0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		const key = createHash("sha1").update(env.project).digest("hex").slice(0, 16);
		const statePath = join(env.root, "store", key, "snapshots.json");
		const raw = JSON.parse(readFileSync(statePath, "utf8"));
		raw.version = 1;
		for (const turn of raw.turns) {
			for (const entry of turn.files) delete entry.afterSha;
		}
		writeFileSync(statePath, JSON.stringify(raw));
		const fresh = storeFor(env);
		const plan = await fresh.planRestore(["u1"]);
		assert.equal(plan.unknown, 1);
		const restore = await fresh.restoreRange(["u1"]);
		assert.deepEqual(restore.restored, ["a.txt"]);
		assert.equal(readFileSync(file, "utf8"), "a0");
	} finally {
		env.cleanup();
	}
});

test("restore keeps a reverse backup of the pre-restore contents", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		writeFileSync(file, "a0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		const restore = await store.restoreRange(["u1"]);
		assert.ok(restore.backupPath);
		assert.equal(readFileSync(join(restore.backupPath, "files", "a.txt"), "utf8"), "a1");
		const manifest = JSON.parse(readFileSync(join(restore.backupPath, "manifest.json"), "utf8"));
		assert.deepEqual(manifest.files, [{ path: "a.txt", existed: true }]);
		assert.equal(readFileSync(file, "utf8"), "a0");
	} finally {
		env.cleanup();
	}
});

test("a file that will be deleted is copied into the backup first", async () => {
	const env = tempProject();
	try {
		const store = storeFor(env);
		await successfulWrite(store, env.project, "new.txt", "u1", "v1", "write");
		const restore = await store.restoreRange(["u1"]);
		assert.deepEqual(restore.deleted, ["new.txt"]);
		assert.ok(restore.backupPath);
		assert.equal(readFileSync(join(restore.backupPath, "files", "new.txt"), "utf8"), "v1");
	} finally {
		env.cleanup();
	}
});

test("a failed backup aborts before any file is touched", async () => {
	const env = tempProject();
	try {
		const file = join(env.project, "a.txt");
		writeFileSync(file, "a0");
		const store = storeFor(env);
		await successfulWrite(store, env.project, "a.txt", "u1", "a1");
		const key = createHash("sha1").update(env.project).digest("hex").slice(0, 16);
		writeFileSync(join(env.root, "store", key, "backups"), "not a directory");
		const restore = await store.restoreRange(["u1"]);
		assert.deepEqual(restore.restored, []);
		assert.match(restore.errors[0] ?? "", /^backup:/);
		assert.equal(readFileSync(file, "utf8"), "a1");
	} finally {
		env.cleanup();
	}
});

test("two pre-read stores merge captures instead of overwriting", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a0");
		writeFileSync(join(env.project, "b.txt"), "b0");
		const first = storeFor(env);
		const second = storeFor(env);
		assert.equal(await first.hasTurns(["u1"]), false);
		assert.equal(await second.hasTurns(["u2"]), false);
		await first.captureBeforeTool("edit", { path: "a.txt" }, "u1");
		await second.captureBeforeTool("edit", { path: "b.txt" }, "u2");
		const fresh = storeFor(env);
		assert.equal(await fresh.hasTurns(["u1"]), true);
		assert.equal(await fresh.hasTurns(["u2"]), true);
		const restore = await fresh.restoreRange(["u1", "u2"]);
		assert.deepEqual(restore.unchanged.slice().sort(), ["a.txt", "b.txt"]);
	} finally {
		env.cleanup();
	}
});

test("two processes capturing concurrently keep both turns", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "f-a.txt"), "a");
		writeFileSync(join(env.project, "f-b.txt"), "b");
		const storeUrl = new URL("../extensions/feature/rewind/snapshot-git.ts", import.meta.url).href;
		const script = [
			`const { SnapshotStore } = await import(${JSON.stringify(storeUrl)});`,
			"const store = new SnapshotStore({ projectCwd: process.env.PROJECT, root: process.env.ROOT });",
			"await new Promise((r) => setTimeout(r, Number(process.env.DELAY)));",
			"const tag = process.env.TAG;",
			'const result = await store.captureBeforeTool("edit", { path: "f-" + tag + ".txt" }, tag);',
			'if (!result.captured) { console.error("capture failed", result); process.exit(2); }',
		].join("\n");
		const run = (tag: string, delay: number): Promise<void> =>
			new Promise((resolve, reject) => {
				const child = spawn(
					process.execPath,
					["--experimental-strip-types", "--input-type=module", "-e", script],
					{
						env: {
							...process.env,
							PROJECT: env.project,
							ROOT: join(env.root, "store"),
							TAG: tag,
							DELAY: String(delay),
						},
						stdio: "ignore",
					},
				);
				child.on("error", reject);
				child.on("close", (code) =>
					code === 0 ? resolve() : reject(new Error(`child ${tag} exited ${code}`)),
				);
			});
		await Promise.all([run("a", 30), run("b", 90)]);
		const fresh = storeFor(env);
		assert.equal(await fresh.hasTurns(["a"]), true);
		assert.equal(await fresh.hasTurns(["b"]), true);
	} finally {
		env.cleanup();
	}
});

test("a stale lock file is reclaimed", async () => {
	const env = tempProject();
	try {
		writeFileSync(join(env.project, "a.txt"), "a0");
		const store = storeFor(env);
		const key = createHash("sha1").update(env.project).digest("hex").slice(0, 16);
		const lock = join(env.root, "store", key, "state.lock");
		mkdirSync(dirname(lock), { recursive: true });
		writeFileSync(lock, "999999\n");
		const old = new Date(Date.now() - 120_000);
		utimesSync(lock, old, old);
		const result = await store.captureBeforeTool("edit", { path: "a.txt" }, "u1");
		assert.equal(result.captured, true);
		assert.equal(existsSync(lock), false);
	} finally {
		env.cleanup();
	}
});
