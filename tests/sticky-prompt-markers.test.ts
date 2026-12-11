import assert from "node:assert/strict";
import test from "node:test";
import { withStickyMarkers } from "../extensions/renderer/mouse/sticky-prompt.ts";

const START = "\x1b_cc:p\x07";
const END = "\x1b_cc:P\x07";

test("withStickyMarkers copies the array instead of mutating it", () => {
	const source = ["first", "middle", "last"];
	const out = withStickyMarkers(source);
	assert.deepEqual(source, ["first", "middle", "last"]);
	assert.deepEqual(out, [`first${START}`, "middle", `last${END}`]);
	assert.notEqual(out, source);
});

test("withStickyMarkers puts both markers on a single-line message", () => {
	assert.deepEqual(withStickyMarkers(["only"]), [`only${START}${END}`]);
});

test("withStickyMarkers returns an empty array for empty input", () => {
	assert.deepEqual(withStickyMarkers([]), []);
});
