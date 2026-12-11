import assert from "node:assert/strict";
import test from "node:test";
import {
	readLinuxClipboardImage,
	readLinuxClipboardText,
} from "../extensions/feature/clipboard-linux.ts";

type Reply = string | Buffer | undefined;

function stub(replies: Record<string, Reply>) {
	const calls: string[] = [];
	const run = (command: string, args: string[]): Buffer | undefined => {
		const key = `${command} ${args.join(" ")}`;
		calls.push(key);
		const value = replies[key];
		if (value === undefined) return undefined;
		return Buffer.isBuffer(value) ? value : Buffer.from(value);
	};
	return { run, calls };
}

const wayland = { WAYLAND_DISPLAY: "wayland-0" } as NodeJS.ProcessEnv;

const LIST = "wl-paste --list-types";
const readKey = (mime: string) => `wl-paste --type ${mime} --no-newline`;

test("picks image/png from the clipboard type list", () => {
	const { run } = stub({
		[LIST]: "text/plain\nimage/png\n",
		[readKey("image/png")]: Buffer.from([1, 2, 3]),
	});
	assert.deepEqual(readLinuxClipboardImage(10, wayland, run), {
		ok: true,
		image: { data: "AQID", mimeType: "image/png" },
	});
});

test("prefers PNG over WebP/JPEG regardless of listing order", () => {
	const { run, calls } = stub({
		[LIST]: "image/webp\nimage/jpeg\nimage/png\n",
		[readKey("image/png")]: Buffer.from([9]),
	});
	const result = readLinuxClipboardImage(10, wayland, run);
	assert.equal(result.ok, true);
	assert.equal(result.ok && result.image.mimeType, "image/png");
	assert.ok(calls.includes(readKey("image/png")));
	assert.ok(!calls.includes(readKey("image/webp")));
});

test("falls back to X11 when Wayland is unavailable", () => {
	const env = { DISPLAY: ":0" } as NodeJS.ProcessEnv;
	const { run } = stub({
		"xclip -selection clipboard -t TARGETS -o": "image/jpeg\n",
		"xclip -selection clipboard -t image/jpeg -o": Buffer.from([7]),
	});
	assert.deepEqual(readLinuxClipboardImage(10, env, run), {
		ok: true,
		image: { data: "Bw==", mimeType: "image/jpeg" },
	});
});

test("reports unsupported when the clipboard has no image MIME", () => {
	const { run } = stub({ [LIST]: "text/plain\n" });
	assert.deepEqual(readLinuxClipboardImage(10, wayland, run), {
		ok: false,
		reason: "unsupported",
	});
});

test("reports too-large before encoding", () => {
	const { run } = stub({
		[LIST]: "image/png\n",
		[readKey("image/png")]: Buffer.from([1, 2, 3]),
	});
	assert.deepEqual(readLinuxClipboardImage(2, wayland, run), {
		ok: false,
		reason: "too-large",
	});
});

test("reports read-error when the type is listed but bytes fail", () => {
	const { run } = stub({ [LIST]: "image/png\n" });
	assert.deepEqual(readLinuxClipboardImage(10, wayland, run), {
		ok: false,
		reason: "read-error",
	});
});

test("no clipboard backend means empty", () => {
	const { run } = stub({});
	assert.deepEqual(readLinuxClipboardImage(10, {}, run), { ok: false, reason: "empty" });
});

test("reads plain text via wl-paste --no-newline", () => {
	const { run } = stub({ "wl-paste --no-newline": "hello" });
	assert.equal(readLinuxClipboardText(wayland, run), "hello");
});
