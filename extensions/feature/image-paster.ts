/**
 * 图片粘贴（image paster）：粘贴/拖拽的图片路径变为第一等图片附件。
 *
 * 底层能力来自 pi-paster（MIT, beowulf11），与 cc-my-pi 的接入经验对齐：
 * 本文件只是"填好配置再启动它"的薄 wrapper，不抄上游源码，上游更新只需升版本号。
 *
 * Linux 补丁：pi-paster 的 readClipboardImage 只覆盖 darwin / win32 / WSL，
 * 原生 Linux 一律 unsupported-platform，且该分支连警告都不弹。这里在
 * session_start 后包一层编辑器工厂，把 PasterEditor 实例的 onPasteImage
 * 换成 wl-paste / xclip 读图，结果仍 store.add 进同一个 AttachmentStore，
 * 占位符 / preview / compress 全部走 pi-paster 原逻辑。非 Linux 不动。
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	createPaster,
	type ImageAttachment,
	type LoadedImage,
	MAX_IMAGE_BYTES,
	type PasterConfig,
} from "pi-paster";
import { config } from "../config/config.ts";
import { readLinuxClipboardImage, readLinuxClipboardText } from "./clipboard-linux.ts";

export type PasterFactory = typeof createPaster;

/**
 * 固定配置（cc-my-pi 验证过的组合）：
 * - collapsible：历史里的提交预览只画折叠帧，比 full-res kitty 逐帧重绘便宜。
 * - includeImagePathsInPrompt：占位→本地路径映射附进 prompt，agent 可操作源文件。
 * - showImagePreview: false：光标悬停预览每次移动都重编码 kitty 图形，粘贴即卡。
 * - deletePlaceholderAsBlock：Backspace 删整个占位，防删剩半个 `[#image N]`。
 */
export const IMAGE_PASTER_OPTIONS: PasterConfig = {
	submittedPreviewStyle: "collapsible",
	includeImagePathsInPrompt: true,
	customEditor: {
		enabled: true,
		showImagePreview: false,
		deletePlaceholderAsBlock: true,
	},
};

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

type ReadImageFn = typeof readLinuxClipboardImage;
type ReadTextFn = typeof readLinuxClipboardText;

/** PasterEditor 的私有 options 形状（与 src/editor.ts 一致），仅取用到的字段。 */
type PasterOptionsAccess = {
	/** store.add 接受 Omit<ImageAttachment,"id"|"placeholder"|"createdAt"> 即 LoadedImage 形状。 */
	store: { add(input: LoadedImage): ImageAttachment };
	notify: (message: string) => void;
	pasteClipboardImage?: () => Promise<ImageAttachment | undefined> | ImageAttachment | undefined;
};

/** 纯结构类型：只声明本补丁要触达的字段，避免与 PasterEditor 的 private 相交成 never。 */
type EditorAccess = {
	onPasteImage?: () => void;
	pasterOptions?: PasterOptionsAccess;
	insertTextAtCursor?: (text: string) => void;
	tui?: { requestRender?: () => void };
};

const PATCHED = Symbol.for("pi-claude-code:linux-clipboard-patched");
const WRAPPED = Symbol.for("pi-claude-code:linux-clipboard-wrapped-factory");

function isNativeLinux(): boolean {
	return process.platform === "linux" && !isWslEnv();
}

function isWslEnv(): boolean {
	return Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP);
}

/** 判断实例是不是 pi-paster 的编辑器（有它的 options + store）。 */
function isPasterEditor(editor: unknown): editor is EditorAccess {
	return (
		!!editor &&
		typeof editor === "object" &&
		typeof (editor as EditorAccess).insertTextAtCursor === "function" &&
		!!(editor as EditorAccess).pasterOptions &&
		typeof (editor as EditorAccess).pasterOptions?.store?.add === "function"
	);
}

/**
 * 覆写单个 PasterEditor 实例的 onPasteImage：
 * 先走扩展自己的 Linux 读图，失败再回退 pi-paster 原生（Windows/macOS）。
 * 成功时直接 store.add + insertTextAtCursor(placeholder)，与
 * PasterEditor.handlePasteClipboardImage 的行为一致。
 */
export function patchEditorOnPasteImage(
	editor: unknown,
	readImage: ReadImageFn = readLinuxClipboardImage,
	readText: ReadTextFn = readLinuxClipboardText,
): void {
	if (!isPasterEditor(editor)) return;
	const target = editor as EditorAccess & Record<symbol, unknown>;
	if (target[PATCHED]) return;
	const options = target.pasterOptions;
	if (!options) return;

	target.onPasteImage = () => {
		void (async () => {
			try {
				const result = readImage(MAX_IMAGE_BYTES);
				if (result.ok) {
					const attachment = options.store.add(result.image);
					target.insertTextAtCursor?.(attachment.placeholder);
					target.tui?.requestRender?.();
					return;
				}
				// 无图时降级文字，复刻 pi 原生 Ctrl+V 的"图→文字"顺序：
				// 剪贴板是文本时 Ctrl+V 应像普通终端粘贴一样插入到光标处。
				if (result.reason === "empty") {
					const text = readText();
					if (text) {
						target.insertTextAtCursor?.(text);
						target.tui?.requestRender?.();
					}
					return;
				}
				// 读图失败（过大/格式不支持）→ 回退 pi-paster 原生再试一次。
				const fallback = await options.pasteClipboardImage?.();
				if (fallback) {
					target.insertTextAtCursor?.(fallback.placeholder);
					target.tui?.requestRender?.();
					return;
				}
				options.notify("paster: clipboard image could not be attached");
			} catch {
				options.notify("paster: clipboard image could not be attached");
			}
		})();
	};
	try {
		target[PATCHED] = true;
	} catch {
		// 非扩展对象：忽略标记，覆写仍然生效
	}
}

/**
 * 包一层编辑器工厂：pi-paster 在 session_start 里 setEditorComponent，
 * 我们在它之后再次 setEditorComponent，给产出的 PasterEditor 打补丁。
 * 不动 node_modules，npm 重装不会被冲掉；上游补了 Linux 后删此 wrapper 即可。
 */
export function wrapEditorFactoryForLinux(ctx: ExtensionContext): void {
	if (!ctx?.hasUI || typeof ctx.ui?.setEditorComponent !== "function") return;
	const current = ctx.ui.getEditorComponent?.() as
		| (EditorFactory & Record<symbol, unknown>)
		| undefined;
	if (typeof current !== "function") return;
	// 已包过就不再嵌套：第二次 session_start 拿到的 current 是上次包的 wrapper，
	// 直接复用，避免每次重开 session 都叠一层。
	if (current[WRAPPED]) return;
	const inner = current;
	const wrapped = ((
		tui: Parameters<EditorFactory>[0],
		theme: Parameters<EditorFactory>[1],
		keybindings: Parameters<EditorFactory>[2],
	) => {
		const editor = inner(tui, theme, keybindings);
		patchEditorOnPasteImage(editor);
		return editor;
	}) as EditorFactory & Record<symbol, unknown>;
	wrapped[WRAPPED] = true;
	ctx.ui.setEditorComponent(wrapped);
}

/** 注册 paster；factory 可注入，测试时传 fake。返回是否实际启用。 */
export function registerImagePaster(
	pi: ExtensionAPI,
	enabled: boolean,
	factory: PasterFactory = createPaster,
): boolean {
	if (!enabled) return false;
	factory(IMAGE_PASTER_OPTIONS)(pi);
	if (isNativeLinux() && typeof pi.on === "function") {
		// pi-paster 的编辑器在 session_start 才装上；我们排在它之后包一层。
		pi.on("session_start", (_event, ctx) => {
			wrapEditorFactoryForLinux(ctx);
		});
	}
	return true;
}

export default function (pi: ExtensionAPI): void {
	registerImagePaster(pi, config.enableImagePaster);
}
