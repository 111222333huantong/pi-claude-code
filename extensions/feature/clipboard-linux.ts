/**
 * Linux 剪贴板读图 / 读字（Wayland / X11）。
 *
 * pi 原生 Ctrl+V 会把图片写成临时文件并插入路径；扩展要在输入框里保留
 * OpenCode 式 `[Image N]` 占位符 + 直接附件，需要自己读剪贴板字节。
 * 这里只做最小实现：列 MIME → 按优先级读字节 → base64，不引入 pi-paster。
 *
 * 策略与 OpenCode 一致：先问 owner 提供哪些 MIME，再按
 * PNG → JPEG → WebP → GIF 的优先级挑一个，避免请求它未提供的类型
 * （GNOME 截图只给 png，浏览器复制可能只给 jpeg）。
 */
import { spawnSync } from "node:child_process";

export type ClipboardImage = { data: string; mimeType: string };

export type LinuxClipboardImageResult =
	| { ok: true; image: ClipboardImage }
	| { ok: false; reason: "empty" | "too-large" | "unsupported" | "read-error" };

/** 与 pi 支持的图片类型一致，按优先级排列。 */
const SUPPORTED_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

type Runner = (command: string, args: string[]) => Buffer | undefined;

type Reader = {
	command: string;
	listArgs: string[];
	readArgs: (mime: string) => string[];
};

function defaultRun(command: string, args: string[]): Buffer | undefined {
	try {
		const result = spawnSync(command, args, {
			timeout: 2000,
			maxBuffer: 20 * 1024 * 1024,
		});
		if (result.error || result.status !== 0) return undefined;
		if (Buffer.isBuffer(result.stdout)) return result.stdout;
		return result.stdout == null ? undefined : Buffer.from(result.stdout);
	} catch {
		return undefined;
	}
}

function readersFor(env: NodeJS.ProcessEnv): Reader[] {
	const readers: Reader[] = [];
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
	return readers;
}

/** 读一次剪贴板图片；env / runner 可注入便于测试。 */
export function readLinuxClipboardImage(
	maxBytes: number,
	env: NodeJS.ProcessEnv = process.env,
	run: Runner = defaultRun,
): LinuxClipboardImageResult {
	let sawReader = false;
	for (const reader of readersFor(env)) {
		const listed = run(reader.command, reader.listArgs);
		if (listed === undefined) continue;
		sawReader = true;
		const types = listed
			.toString("utf8")
			.split(/\r?\n/)
			.map((value) => value.trim().toLowerCase())
			.filter(Boolean);
		const mimeType = SUPPORTED_MIME_TYPES.find((mime) => types.includes(mime));
		if (!mimeType) continue;
		const bytes = run(reader.command, reader.readArgs(mimeType));
		if (bytes === undefined) return { ok: false, reason: "read-error" };
		if (bytes.length === 0) return { ok: false, reason: "empty" };
		if (bytes.length > maxBytes) return { ok: false, reason: "too-large" };
		return { ok: true, image: { data: bytes.toString("base64"), mimeType } };
	}
	return { ok: false, reason: sawReader ? "unsupported" : "empty" };
}

/** 读剪贴板纯文本；无文字 / 后端不可用返回 undefined。 */
export function readLinuxClipboardText(
	env: NodeJS.ProcessEnv = process.env,
	run: Runner = defaultRun,
): string | undefined {
	for (const reader of readersFor(env)) {
		const args =
			reader.command === "wl-paste" ? ["--no-newline"] : ["-selection", "clipboard", "-o"];
		const bytes = run(reader.command, args);
		if (bytes === undefined) continue;
		const text = bytes.toString("utf8");
		if (text !== "") return text;
	}
	return undefined;
}
