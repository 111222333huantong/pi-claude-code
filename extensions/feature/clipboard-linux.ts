/**
 * Linux 剪贴板读图（Wayland / X11）。
 *
 * pi-paster 的 readClipboardImage 只覆盖 darwin / win32 / WSL，原生 Linux
 * 一律 unsupported-platform。本模块在扩展侧补 wl-paste / xclip 一路，
 * 返回与 pi-paster 相同的 LoadedImage 形状，由 image-paster 注入编辑器。
 *
 * 策略与 pi 内置 readClipboardImage 一致：先问剪贴板 owner 提供哪些
 * MIME 类型，挑第一个 image/* 再按该类型读字节——避免向 owner 请求它
 * 并未提供的类型（GNOME 截图只给 png，浏览器复制可能只给 jpeg）。
 */
import { spawnSync } from "node:child_process";
import {
	detectImageMimeType,
	dimensionsForImage,
	type LoadedImage,
	type SupportedImageMimeType,
} from "pi-paster";

export type LinuxClipboardImageResult =
	| { ok: true; image: LoadedImage }
	| { ok: false; reason: "empty" | "too-large" | "unsupported" | "read-error" };

type ClipboardReader = {
	command: string;
	listArgs: string[];
	readArgs: (mime: string) => string[];
};

const SUPPORTED = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function extensionFor(mimeType: SupportedImageMimeType): string {
	return mimeType === "image/jpeg" ? "jpg" : (mimeType.split("/")[1] ?? "png");
}

/** 读一次剪贴板；env 可注入便于测试。 */
export function readLinuxClipboardImage(
	maxBytes: number,
	env: NodeJS.ProcessEnv = process.env,
): LinuxClipboardImageResult {
	const readers: ClipboardReader[] = [];
	if (env.WAYLAND_DISPLAY) {
		readers.push({
			command: "wl-paste",
			listArgs: ["--list-types"],
			readArgs: (mime) => ["--type", mime, "--no-newline"],
		});
	}
	if (env.DISPLAY) {
		readers.push({
			command: "xclip",
			listArgs: ["-selection", "clipboard", "-t", "TARGETS", "-o"],
			readArgs: (mime) => ["-selection", "clipboard", "-t", mime, "-o"],
		});
	}

	for (const reader of readers) {
		const list = spawnSync(reader.command, reader.listArgs, {
			timeout: 2000,
			encoding: "utf8",
			maxBuffer: 1024 * 1024,
		});
		if (list.status !== 0) continue;
		const offered = (list.stdout || "")
			.split(/\r?\n/)
			.map((t) => t.trim().toLowerCase())
			.filter(Boolean);
		// 优先受支持的具体类型；否则接受任意 image/* 交给 detectImageMimeType 判。
		const mime =
			offered.find((t) => SUPPORTED.has(t)) ?? offered.find((t) => t.startsWith("image/"));
		if (!mime) continue;

		// 不带 encoding：stdout 必须保持 Buffer，二进制不能被 UTF-8 解码。
		const out = spawnSync(reader.command, reader.readArgs(mime), {
			timeout: 5000,
			maxBuffer: maxBytes + 1024,
		});
		if (out.status !== 0) continue;
		const bytes = Buffer.isBuffer(out.stdout) ? out.stdout : Buffer.from(out.stdout ?? "");
		if (bytes.length === 0) continue;
		if (bytes.length > maxBytes) return { ok: false, reason: "too-large" };
		const mimeType = detectImageMimeType(bytes);
		if (!mimeType) return { ok: false, reason: "unsupported" };
		const data = bytes.toString("base64");
		return {
			ok: true,
			image: {
				originalPath: `clipboard.${extensionFor(mimeType)}`,
				mimeType,
				data,
				dimensions: dimensionsForImage(data, mimeType),
			},
		};
	}
	return { ok: false, reason: "empty" };
}

/**
 * Linux 剪贴板纯文本（Wayland wl-paste / X11 xclip / xsel）。
 * 与 pi 内置 readClipboardText 的命令选择一致；无文本或工具缺失返回 undefined。
 * wl-paste 的 --no-newline 去掉尾部换行；xclip/xsel 原样输出。
 */
export function readLinuxClipboardText(env: NodeJS.ProcessEnv = process.env): string | undefined {
	const readers: Array<{ command: string; args: string[] }> = [];
	if (env.WAYLAND_DISPLAY) {
		readers.push({ command: "wl-paste", args: ["--no-newline", "--type", "text"] });
	}
	if (env.DISPLAY) {
		readers.push(
			{ command: "xclip", args: ["-selection", "clipboard", "-out"] },
			{ command: "xsel", args: ["--clipboard", "--output"] },
		);
	}
	for (const reader of readers) {
		const out = spawnSync(reader.command, reader.args, {
			timeout: 5000,
			encoding: "utf8",
			maxBuffer: 16 * 1024 * 1024,
		});
		if (out.status === 0) return out.stdout || undefined;
	}
	return undefined;
}
