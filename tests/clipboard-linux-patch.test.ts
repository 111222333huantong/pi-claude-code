import assert from "node:assert/strict";
import test from "node:test";
import {
	patchEditorOnPasteImage,
	wrapEditorFactoryForLinux,
} from "../extensions/feature/image-paster.ts";

type FakeEditor = {
	onPasteImage?: () => void;
	pasterOptions?: {
		store: { add(input: unknown): { placeholder: string } };
		notify: (m: string) => void;
		pasteClipboardImage?: () => Promise<{ placeholder: string } | undefined>;
	};
	insertTextAtCursor?: (t: string) => void;
	tui?: { requestRender?: () => void };
};

function makePasterEditor(overrides: Partial<FakeEditor> = {}): FakeEditor {
	return {
		pasterOptions: {
			store: { add: () => ({ placeholder: "[#image 1]" }) },
			notify: () => {},
			pasteClipboardImage: async () => undefined,
		},
		insertTextAtCursor: () => {},
		tui: { requestRender: () => {} },
		...overrides,
	};
}

function flushMicrotasks(): Promise<void> {
	return new Promise((r) => setImmediate(r));
}

test("patchEditorOnPasteImage: 非 paster editor 直接跳过", () => {
	assert.doesNotThrow(() => patchEditorOnPasteImage({}));
	assert.doesNotThrow(() => patchEditorOnPasteImage(null));
	assert.doesNotThrow(() => patchEditorOnPasteImage({ insertTextAtCursor: () => {} }));
});

test("patchEditorOnPasteImage: 成功读图 → store.add + insertTextAtCursor + render", async () => {
	const calls: string[] = [];
	const editor = makePasterEditor({
		pasterOptions: {
			store: {
				add: (img: unknown) => {
					calls.push(`add:${(img as { originalPath: string }).originalPath}`);
					return { placeholder: "[#image 1]" };
				},
			},
			notify: () => {},
		},
		insertTextAtCursor: (t) => calls.push(`insert:${t}`),
		tui: { requestRender: () => calls.push("render") },
	});
	patchEditorOnPasteImage(
		editor,
		() => ({
			ok: true,
			image: {
				originalPath: "clipboard.png",
				mimeType: "image/png",
				data: "AAA=",
				dimensions: { widthPx: 1, heightPx: 1 },
			},
		}),
		() => undefined,
	);
	editor.onPasteImage?.();
	await flushMicrotasks();
	assert.deepEqual(calls, ["add:clipboard.png", "insert:[#image 1]", "render"]);
});

test("patchEditorOnPasteImage: 无图但有文字 → 降级插入文字", async () => {
	const calls: string[] = [];
	const editor = makePasterEditor({
		insertTextAtCursor: (t) => calls.push(`insert:${t}`),
		tui: { requestRender: () => calls.push("render") },
	});
	patchEditorOnPasteImage(
		editor,
		() => ({ ok: false, reason: "empty" }),
		() => "hello clipboard",
	);
	editor.onPasteImage?.();
	await flushMicrotasks();
	assert.deepEqual(calls, ["insert:hello clipboard", "render"]);
});

test("patchEditorOnPasteImage: 无图无文字 → 静默 return，不打扰用户", async () => {
	const calls: string[] = [];
	const editor = makePasterEditor({
		pasterOptions: {
			store: { add: () => ({ placeholder: "" }) },
			notify: (m) => calls.push(`notify:${m}`),
		},
	});
	patchEditorOnPasteImage(
		editor,
		() => ({ ok: false, reason: "empty" }),
		() => undefined,
	);
	editor.onPasteImage?.();
	await flushMicrotasks();
	assert.deepEqual(calls, []);
});

test("patchEditorOnPasteImage: too-large → 回退 pi-paster 原生路径", async () => {
	const calls: string[] = [];
	const editor = makePasterEditor({
		pasterOptions: {
			store: { add: () => ({ placeholder: "" }) },
			notify: () => {},
			pasteClipboardImage: async () => {
				calls.push("native-fallback");
				return { placeholder: "[#image 2]" };
			},
		},
		insertTextAtCursor: (t) => calls.push(`insert:${t}`),
		tui: { requestRender: () => calls.push("render") },
	});
	patchEditorOnPasteImage(editor, () => ({ ok: false, reason: "too-large" }));
	editor.onPasteImage?.();
	await flushMicrotasks();
	assert.deepEqual(calls, ["native-fallback", "insert:[#image 2]", "render"]);
});

test("patchEditorOnPasteImage: read-error + 无原生 fallback → notify", async () => {
	const calls: string[] = [];
	const editor = makePasterEditor({
		pasterOptions: {
			store: { add: () => ({ placeholder: "" }) },
			notify: (m) => calls.push(`notify:${m}`),
			pasteClipboardImage: async () => undefined,
		},
	});
	patchEditorOnPasteImage(editor, () => ({ ok: false, reason: "read-error" }));
	editor.onPasteImage?.();
	await flushMicrotasks();
	assert.deepEqual(calls, ["notify:paster: clipboard image could not be attached"]);
});

test("patchEditorOnPasteImage: 同一实例 patch 两次不会覆盖第二次", () => {
	const editor = makePasterEditor();
	patchEditorOnPasteImage(
		editor,
		() => ({ ok: false, reason: "empty" }),
		() => "first",
	);
	const first = editor.onPasteImage;
	patchEditorOnPasteImage(
		editor,
		() => ({ ok: false, reason: "empty" }),
		() => "second",
	);
	assert.strictEqual(editor.onPasteImage, first, "PATCHED 标记应阻止二次覆写");
});

test("wrapEditorFactoryForLinux: 第二次调用不叠加 wrapper", () => {
	let factoryCalls = 0;
	let setCalls = 0;
	const fakeEditor = makePasterEditor();
	const originalFactory = () => {
		factoryCalls++;
		return fakeEditor;
	};
	let currentFactory: unknown = originalFactory;
	const ctx = {
		hasUI: true,
		ui: {
			getEditorComponent: () => currentFactory,
			setEditorComponent: (f: unknown) => {
				setCalls++;
				currentFactory = f;
			},
		},
	} as unknown as Parameters<typeof wrapEditorFactoryForLinux>[0];

	wrapEditorFactoryForLinux(ctx);
	assert.equal(setCalls, 1);
	// 模拟第二次 session_start：current 现在是 wrapper
	wrapEditorFactoryForLinux(ctx);
	assert.equal(setCalls, 1, "已包过就不应再 setEditorComponent");
	// wrapper 仍能产出 editor
	(currentFactory as () => unknown)();
	assert.equal(factoryCalls, 1);
});
