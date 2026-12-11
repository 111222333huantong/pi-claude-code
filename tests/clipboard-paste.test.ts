import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	clipboardImageMarker,
	EMPTY_BRACKETED_PASTE,
	findMarkerNumbers,
	isImageFilePath,
	registerClipboardPaste,
} from "../extensions/feature/clipboard-paste.ts";

function makePi() {
	const handlers = new Map<string, Function>();
	const ui = {
		pasted: [] as string[],
		notifies: [] as string[],
		terminalInputs: [] as Function[],
		pasteToEditor(text: string) {
			this.pasted.push(text);
		},
		notify(message: string) {
			this.notifies.push(message);
		},
		onTerminalInput(handler: Function) {
			this.terminalInputs.push(handler);
			return () => {};
		},
	};
	const pi = {
		on(name: string, handler: Function) {
			handlers.set(name, handler);
		},
	};
	return { pi: pi as any, handlers, ui };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

async function start(handlers: Map<string, Function>, ui: any) {
	await handlers.get("session_start")?.({}, { hasUI: true, ui });
}

function pressCtrlV(ui: any) {
	return ui.terminalInputs.map((handler: Function) => handler("\x16"));
}

const okImage = () => ({
	ok: true as const,
	image: { data: "aGVsbG8=", mimeType: "image/png" },
});
const noImage = () => ({ ok: false as const, reason: "empty" as const });

test("registration: disabled or non-Linux is a no-op", () => {
	const a = makePi();
	assert.equal(registerClipboardPaste(a.pi, { enabled: false, platform: "linux" }), false);
	const b = makePi();
	assert.equal(registerClipboardPaste(b.pi, { enabled: true, platform: "darwin" }), false);
	const c = makePi();
	assert.equal(registerClipboardPaste(c.pi, { enabled: true, platform: "linux" }), true);
});

test("isImageFilePath matches image extensions only", () => {
	assert.equal(isImageFilePath("/shots/a.png"), true);
	assert.equal(isImageFilePath("~/pic/PHOTO.JPG"), true);
	assert.equal(isImageFilePath("notes.txt"), false);
	assert.equal(isImageFilePath("noext"), false);
	assert.equal(isImageFilePath("a.png\nb.png"), false);
});

test("markers are numbered in occurrence order", () => {
	assert.equal(clipboardImageMarker(1), "[Image 1]");
	const text = `look at ${clipboardImageMarker(2)} and ${clipboardImageMarker(1)} ok`;
	assert.deepEqual(findMarkerNumbers(text), [2, 1]);
	assert.deepEqual(findMarkerNumbers("plain text"), []);
});

test("ctrl+v with clipboard image: consumed, marker has trailing space, input attaches", async () => {
	const { pi, handlers, ui } = makePi();
	const now = 1000;
	const ok = registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => now,
		readImage: okImage,
		readText: () => undefined,
	});
	assert.equal(ok, true);
	await start(handlers, ui);
	const results = pressCtrlV(ui);
	assert.deepEqual(results, [{ consume: true }]);
	await flush();
	assert.deepEqual(ui.pasted, ["[Image 1] "]);
	const result = await handlers.get("input")?.({
		source: "interactive",
		text: "check this [Image 1]",
		images: [],
	});
	assert.equal(result.action, "transform");
	assert.equal(result.text, "check this [Image 1]");
	assert.equal(result.images.length, 1);
	assert.equal(result.images[0].mimeType, "image/png");
});

test("ctrl+v with clipboard text: inserted, no attachment", async () => {
	const { pi, handlers, ui } = makePi();
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => 2000,
		readImage: noImage,
		readText: () => "hello\r\nworld",
	});
	await start(handlers, ui);
	pressCtrlV(ui);
	await flush();
	assert.deepEqual(ui.pasted, ["hello\nworld"]);
	const result = await handlers.get("input")?.({
		source: "interactive",
		text: "hello\nworld",
		images: [],
	});
	assert.equal(result.action, "continue");
});

test("ctrl+v with empty clipboard: announced once", async () => {
	const { pi, handlers, ui } = makePi();
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => 3000,
		readImage: noImage,
		readText: () => undefined,
	});
	await start(handlers, ui);
	pressCtrlV(ui);
	await flush();
	assert.ok(ui.notifies.some((m) => m.includes("empty")));
});

test("debounce: ctrl+v + empty-paste within window runs once", async () => {
	const { pi, handlers, ui } = makePi();
	let reads = 0;
	let now = 4000;
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => now,
		readImage: () => {
			reads++;
			return noImage();
		},
		readText: () => "x",
	});
	await start(handlers, ui);
	pressCtrlV(ui);
	now += 100;
	for (const handler of ui.terminalInputs) handler(`abc${EMPTY_BRACKETED_PASTE}def`);
	await flush();
	assert.equal(reads, 1);
});

test("empty bracketed-paste with image: attaches, no empty warning", async () => {
	const { pi, handlers, ui } = makePi();
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => 5000,
		readImage: okImage,
		readText: () => undefined,
	});
	await start(handlers, ui);
	for (const handler of ui.terminalInputs) handler(EMPTY_BRACKETED_PASTE);
	await flush();
	assert.deepEqual(ui.pasted, ["[Image 1] "]);
	assert.ok(!ui.notifies.some((m) => m.includes("empty")));
});

test("non-empty terminal input is ignored", async () => {
	const { pi, handlers, ui } = makePi();
	let reads = 0;
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => 6000,
		readImage: () => {
			reads++;
			return noImage();
		},
		readText: () => undefined,
	});
	await start(handlers, ui);
	for (const handler of ui.terminalInputs) handler("plain typed text");
	await flush();
	assert.equal(reads, 0);
	assert.deepEqual(ui.pasted, []);
});

test("two pastes get sequential numbers and both attach", async () => {
	const { pi, handlers, ui } = makePi();
	let now = 8000;
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => now,
		readImage: okImage,
		readText: () => undefined,
	});
	await start(handlers, ui);
	pressCtrlV(ui);
	now += 1000;
	pressCtrlV(ui);
	await flush();
	assert.deepEqual(ui.pasted, ["[Image 1] ", "[Image 2] "]);
	const result = await handlers.get("input")?.({
		source: "interactive",
		text: "compare [Image 1] vs [Image 2]",
		images: [],
	});
	assert.equal(result.action, "transform");
	assert.equal(result.text, "compare [Image 1] vs [Image 2]");
	assert.equal(result.images.length, 2);
});

test("input without markers drops stale pending images", async () => {
	const { pi, handlers, ui } = makePi();
	const now = 7000;
	registerClipboardPaste(pi, {
		enabled: true,
		platform: "linux",
		now: () => now,
		readImage: okImage,
		readText: () => undefined,
	});
	await start(handlers, ui);
	pressCtrlV(ui);
	await flush();
	const result = await handlers.get("input")?.({
		source: "interactive",
		text: "no marker here",
		images: [],
	});
	assert.equal(result.action, "continue");
});

test("clipboard text that is an image path attaches the file", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ccstyle-paste-"));
	const file = join(dir, "shot.png");
	writeFileSync(file, Buffer.from([1, 2, 3]));
	try {
		const { pi, handlers, ui } = makePi();
		registerClipboardPaste(pi, {
			enabled: true,
			platform: "linux",
			now: () => 9000,
			readImage: noImage,
			readText: () => file,
		});
		await start(handlers, ui);
		pressCtrlV(ui);
		await flush();
		assert.deepEqual(ui.pasted, ["[Image 1] "]);
		const result = await handlers.get("input")?.({
			source: "interactive",
			text: "[Image 1] what is this",
			images: [],
		});
		assert.equal(result.action, "transform");
		assert.equal(result.text, "[Image 1] what is this");
		assert.deepEqual(result.images[0], {
			type: "image",
			data: "AQID",
			mimeType: "image/png",
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
