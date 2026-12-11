/**
 * OpenCode 式图片粘贴：`[Image N]` 占位符 + 直接附件。
 *
 * pi 原生 Ctrl+V 会把图片写成临时文件并插入路径；连续粘贴时两个路径还会
 * 直接拼在一起。本模块在 Linux 上接管 Ctrl+V：
 *
 * 1. 读剪贴板图片 → 在光标处插入 `[Image N] `（带尾随空格，天然分隔）；
 * 2. 提交时 `input` 钩子把占位符换成真正的 image 附件，模型直接看到图；
 * 3. 剪贴板是图片文件路径 → 读文件挂附件；否则按普通文字插入；
 * 4. 空 bracketed-paste 壳（终端吞键）走同一流程，800ms 防抖。
 *
 * 与 OpenCode 的 prompt 实现对齐；不含编辑器工厂替换，不依赖 pi-paster。
 * Windows / macOS 仍用 pi 原生粘贴（插入路径）。
 */
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { config } from "../config/config.ts";
import {
	type ClipboardImage,
	type LinuxClipboardImageResult,
	readLinuxClipboardImage,
	readLinuxClipboardText,
} from "./clipboard-linux.ts";

/** 占位标记 `[Image N]`：按入队顺序编号，会话内递增。 */
export const clipboardImageMarker = (n: number): string => `[Image ${n}]`;

/** 匹配占位标记，捕获编号。 */
export const IMAGE_MARKER_RE = /\[Image (\d+)\]/g;

/** 空粘贴壳：图片无文本形态时终端送出的空 bracketed-paste。 */
export const EMPTY_BRACKETED_PASTE = "\x1b[200~\x1b[201~";

/** 两路触发的去重窗口（毫秒）。 */
export const PASTE_DEBOUNCE_MS = 800;

/** 单张图片上限，与 pi 原生读剪贴板一致。 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".bmp": "image/bmp",
};

type PendingImage = { type: "image"; data: string; mimeType: string };

export type ClipboardPasteDeps = {
	enabled?: boolean;
	platform?: string;
	now?: () => number;
	readImage?: () => LinuxClipboardImageResult;
	readText?: () => string | undefined;
};

/** 纯扩展名判定（大小写不敏感）；存在性由调用方确认。 */
export function isImageFilePath(text: string): boolean {
	const trimmed = text.trim();
	if (trimmed === "" || /\n/.test(trimmed)) return false;
	const lower = trimmed.toLowerCase();
	const dot = lower.lastIndexOf(".");
	if (dot < 0) return false;
	return lower.slice(dot) in IMAGE_MIME_BY_EXTENSION;
}

/** 文本里出现的占位编号（按首次出现顺序，去重）。 */
export function findMarkerNumbers(text: string): number[] {
	const seen = new Set<number>();
	IMAGE_MARKER_RE.lastIndex = 0;
	let match: RegExpExecArray | null = IMAGE_MARKER_RE.exec(text);
	while (match !== null) {
		seen.add(Number(match[1]));
		match = IMAGE_MARKER_RE.exec(text);
	}
	return [...seen];
}

export function registerClipboardPaste(pi: ExtensionAPI, deps: ClipboardPasteDeps = {}): boolean {
	const enabled = deps.enabled ?? true;
	const platform = deps.platform ?? process.platform;
	// 仅 Linux：Windows/macOS 用 pi 原生粘贴，避免在未验证平台接管 Ctrl+V。
	if (!enabled || platform !== "linux") return false;
	const now = deps.now ?? Date.now;
	const readImage = deps.readImage ?? (() => readLinuxClipboardImage(MAX_IMAGE_BYTES));
	const readText = deps.readText ?? (() => readLinuxClipboardText());
	const pending = new Map<number, PendingImage>();
	let nextMarkerNumber = 1;
	let lastTrigger = 0;

	const insertMarker = (ctx: any): void => {
		const marker = clipboardImageMarker(nextMarkerNumber++);
		const text = `${marker} `;
		if (typeof ctx.ui?.pasteToEditor === "function") {
			ctx.ui.pasteToEditor(text);
			return;
		}
		const current = typeof ctx.ui?.getEditorText === "function" ? ctx.ui.getEditorText() : "";
		ctx.ui?.setEditorText?.(current ? `${current}${text}` : text);
	};

	const attachImage = (ctx: any, image: ClipboardImage): void => {
		pending.set(nextMarkerNumber, {
			type: "image",
			data: image.data,
			mimeType: image.mimeType,
		});
		insertMarker(ctx);
	};

	const attachImageFile = (ctx: any, path: string): boolean => {
		const mimeType = IMAGE_MIME_BY_EXTENSION[extname(path).toLowerCase()];
		if (!mimeType) return false;
		try {
			const bytes = readFileSync(path);
			if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return false;
			attachImage(ctx, { data: bytes.toString("base64"), mimeType });
			return true;
		} catch {
			return false;
		}
	};

	/** 两路共用的粘贴流程。announceEmpty 只用于快捷键直按（空粘贴壳走静默）。 */
	const pasteFromClipboard = async (ctx: any, announceEmpty: boolean): Promise<void> => {
		if (!ctx?.hasUI || !ctx?.ui) return;
		try {
			const image = readImage();
			if (image.ok) {
				attachImage(ctx, image.image);
				ctx.ui.notify?.("Image attached from clipboard.", "info");
				return;
			}
		} catch {
			/* 读图失败则继续尝试文字，与 OpenCode 的降级顺序一致。 */
		}
		let raw: string | undefined;
		try {
			raw = readText();
		} catch {
			raw = undefined;
		}
		// 终端/剪贴板常见 CRLF，统一成 LF。
		const text = (raw ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
		const content = text.trim();
		if (content === "") {
			if (announceEmpty) ctx.ui.notify?.("Clipboard is empty.", "info");
			return;
		}
		// 剪贴板是图片文件路径 → 直接读文件挂附件。
		if (isImageFilePath(content) && existsSync(content) && attachImageFile(ctx, content)) return;
		if (typeof ctx.ui?.pasteToEditor === "function") ctx.ui.pasteToEditor(text);
		else ctx.ui?.setEditorText?.(text);
	};

	const attemptPaste = (ctx: any, announceEmpty: boolean): void => {
		const at = now();
		if (at - lastTrigger < PASTE_DEBOUNCE_MS) return;
		lastTrigger = at;
		void pasteFromClipboard(ctx, announceEmpty);
	};

	pi.on("input", async (event) => {
		if (event.source === "extension") return { action: "continue" as const };
		if (pending.size === 0) return { action: "continue" as const };
		const numbers = findMarkerNumbers(event.text);
		if (numbers.length === 0) {
			// 标记被删光 = 用户放弃，丢弃全部 pending。
			pending.clear();
			return { action: "continue" as const };
		}
		const images: PendingImage[] = [];
		for (const n of numbers) {
			const image = pending.get(n);
			if (image) {
				images.push(image);
				pending.delete(n);
			}
		}
		if (images.length === 0) return { action: "continue" as const };
		// 标记保留在正文里：历史消息仍能看到 `[Image N]`，模型不支持图片时
		// 也不会只剩空文本；附件另行附加。
		return {
			action: "transform" as const,
			text: event.text.trim(),
			images: [...(event.images ?? []), ...images],
		};
	});

	let unsubscribeTerminalInput: (() => void) | undefined;
	pi.on("session_start", (_event, ctx) => {
		if (!ctx?.hasUI || typeof ctx.ui?.onTerminalInput !== "function") return;
		unsubscribeTerminalInput?.();
		unsubscribeTerminalInput = ctx.ui.onTerminalInput((data: string) => {
			// 直接吃掉 Ctrl+V（0x16），避开与内置 app.clipboard.pasteImage 的快捷键冲突。
			if (data === "\x16") {
				attemptPaste(ctx, true);
				return { consume: true };
			}
			if (typeof data === "string" && data.includes(EMPTY_BRACKETED_PASTE)) {
				attemptPaste(ctx, false);
			}
			return undefined;
		});
	});
	pi.on("session_shutdown", () => {
		unsubscribeTerminalInput?.();
		unsubscribeTerminalInput = undefined;
		pending.clear();
		nextMarkerNumber = 1;
	});

	return true;
}

export default function (pi: ExtensionAPI): void {
	registerClipboardPaste(pi, { enabled: config.enableImagePaster });
}
