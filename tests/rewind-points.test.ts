import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	collectRewindPoints,
	previewOf,
	REWIND_POINT_LIMIT,
	REWIND_PREVIEW_MAX,
} from "../extensions/feature/rewind/points.ts";

function userEntry(id: string, parentId: string | null, content: unknown): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", content, timestamp: 0 },
	} as unknown as SessionEntry;
}

function assistantEntry(id: string, parentId: string): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 0 },
	} as unknown as SessionEntry;
}

test("collectRewindPoints returns newest-first with parent as target", () => {
	const branch = [
		userEntry("u1", "sys", "first prompt"),
		assistantEntry("a1", "u1"),
		userEntry("u2", "a1", "second\nline"),
	];
	const points = collectRewindPoints(branch);
	assert.deepEqual(
		points.map((point) => point.entryId),
		["u2", "u1"],
	);
	assert.equal(points[0].targetId, "a1");
	assert.equal(points[1].targetId, "sys");
	assert.equal(points[0].prompt, "second\nline");
	assert.equal(points[0].preview, "second");
});

test("collectRewindPoints joins text blocks and flags images", () => {
	const branch = [
		userEntry("u1", "sys", [
			{ type: "text", text: "hello" },
			{ type: "image", data: "...", mimeType: "image/png" },
			{ type: "text", text: "world" },
		]),
	];
	const [point] = collectRewindPoints(branch);
	assert.equal(point.prompt, "hello\nworld");
	assert.equal(point.hasImages, true);
	assert.equal(point.preview, "hello");
});

test("collectRewindPoints skips roots, empty turns and non-message entries", () => {
	const branch = [
		userEntry("root", null, "root"),
		userEntry("empty", "sys", ""),
		userEntry("emptyArray", "sys", []),
		{
			type: "compaction",
			id: "c1",
			parentId: "sys",
			timestamp: "2026-01-01T00:00:00.000Z",
			summary: "...",
			firstKeptEntryId: "sys",
			tokensBefore: 1,
		} as SessionEntry,
	];
	assert.deepEqual(collectRewindPoints(branch), []);
});

test("collectRewindPoints caps at the limit while keeping the newest", () => {
	const branch: SessionEntry[] = [];
	for (let i = 0; i < REWIND_POINT_LIMIT + 5; i++) {
		branch.push(userEntry(`u${i}`, i === 0 ? "sys" : `u${i - 1}`, `prompt ${i}`));
	}
	const points = collectRewindPoints(branch);
	assert.equal(points.length, REWIND_POINT_LIMIT);
	assert.equal(points[0].entryId, `u${REWIND_POINT_LIMIT + 4}`);
});

test("previewOf collapses whitespace and truncates with an ellipsis", () => {
	assert.equal(previewOf("  a   b  ", false), "a b");
	assert.equal(previewOf("", true), "[Image]");
	const long = "x".repeat(REWIND_PREVIEW_MAX + 20);
	const preview = previewOf(long, false);
	assert.equal(preview.length, REWIND_PREVIEW_MAX);
	assert.ok(preview.endsWith("…"));
});
