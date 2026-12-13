import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
