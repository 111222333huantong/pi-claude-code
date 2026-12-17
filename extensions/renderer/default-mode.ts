/**
 * default mode（config.mode === "on" / "compact"）：Claude Code 风格工具卡渲染。
 *
 * 渲染由公开 registerToolRenderer 解析器接管（零原型补丁）；卡片怎么画在
 * tool/ccstyle-tool.ts，本文件只负责注册 resolver、所有权与展开背景。
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getToolExecutionPrototype } from "../compat/pi-internals.ts";
import { config, isExcludedRenderer } from "../config/config.ts";
import {
	GLOBAL_TOOL_RENDER_PATCH,
	patchRegistry,
	TOOL_EXPANDED_BACKGROUND_PATCH,
} from "../utils/patch-keys.ts";
import { createCcstyleTool } from "./tool/ccstyle-tool.ts";
import type { WriteExecutionMetadataStore } from "./tool/diff/index.ts";
import { getMessageDisplayTheme } from "./tool/message-display.ts";
import { clearAllAnimations, toolCardBgSlot } from "./tool/tool-state.ts";

export { shouldRenderRichDiff } from "./tool/ccstyle-tool.ts";

/** 纯解析：resolver 与测试共用；不读 env，只按 mode / excludeRenderers 决定是否包装。 */
export function resolveCcstyleToolRenderers(
	toolName: string,
	next: () => any,
	writeExecutionMetadata: WriteExecutionMetadataStore,
): any {
	if (config.mode === "off" || isExcludedRenderer(toolName, config.excludeRenderers)) {
		return next();
	}
	const downstream = next();
	const original = downstream ?? { name: toolName, label: toolName };
	return createCcstyleTool(original, writeExecutionMetadata, toolName);
}

export function registerPublicToolRendererSpike(
	pi: ExtensionAPI,
	writeExecutionMetadata: WriteExecutionMetadataStore,
): void {
	const register = (pi as any).registerToolRenderer;
	if (typeof register !== "function") return;
	register.call(pi, (toolName: string, next: () => any) =>
		resolveCcstyleToolRenderers(toolName, next, writeExecutionMetadata),
	);
}

/** 排除名单内且自带 renderer 的工具保留原渲染；excludeRenderers 里的工具也交给原生渲染器。 */
export function preservesOriginalRenderer(
	extensionDefinition: any,
	toolName: string,
	builtInToolDefinition?: any,
	excludeRenderers: readonly string[] = config.excludeRenderers,
): boolean {
	if (!isExcludedRenderer(toolName, excludeRenderers)) return false;
	return [extensionDefinition, builtInToolDefinition].some(
		(definition) =>
			definition?.renderShell === "self" ||
			typeof definition?.renderCall === "function" ||
			typeof definition?.renderResult === "function",
	);
}

export type DefaultModeHooks = {
	/** 本次安装是否仍持有 default mode 所有权。 */
	isOwner(): boolean;
	shutdown(): void;
};

type ToolExpandedBackgroundPatch = {
	active: boolean;
	prototype: any;
	installed: (...args: any[]) => void;
	original: (...args: any[]) => void;
	dispose: () => void;
};

/** 展开面板背景按工具状态取槽位；折叠行保持原生状态色。
 *  compact 下 ask_user_question 等普通工具的展开也走原生 contentBox，
 *  这里按同一套状态覆盖它的底色。
 *  必须在 compact-mode 之后安装，shutdown 时先于 compact-mode 释放。 */
export function installToolExpandedBackground(): () => void {
	const previous = patchRegistry.get<ToolExpandedBackgroundPatch>(TOOL_EXPANDED_BACKGROUND_PATCH);
	if (previous) previous.dispose();
	const prototype = getToolExecutionPrototype() as unknown as
		| { updateDisplay: () => void }
		| undefined;
	if (!prototype) return () => {};
	const original = prototype.updateDisplay;
	const patch: ToolExpandedBackgroundPatch = {
		active: true,
		prototype,
		installed: function (this: any) {
			original.call(this);
			if (!patch.active || config.mode === "off" || !this.expanded) return;
			const theme = getMessageDisplayTheme();
			if (!theme?.bg) return;
			const box = this.contentBox;
			// 展开最外层卡片：上下左右内间距 1 格
			if (box) {
				box.paddingX = 1;
				box.paddingY = 1;
				if (box.setBgFn) {
					const slot = toolCardBgSlot(this);
					box.setBgFn((text: string) => theme.bg(slot, text));
				}
			}
		},
		original,
		dispose: () => {
			patch.active = false;
			if (prototype.updateDisplay === patch.installed) {
				prototype.updateDisplay = original;
			}
			patchRegistry.dispose(TOOL_EXPANDED_BACKGROUND_PATCH, patch);
		},
	};
	prototype.updateDisplay = patch.installed;
	patchRegistry.install(TOOL_EXPANDED_BACKGROUND_PATCH, patch);
	return patch.dispose;
}

type DefaultModeOwner = { active: boolean };

/** 登记 default mode 所有权；渲染由公开 registerToolRenderer 解析器负责，不再改组件原型。 */
export function installDefaultMode(
	_writeExecutionMetadata: WriteExecutionMetadataStore,
): DefaultModeHooks {
	const token: DefaultModeOwner = { active: true };
	patchRegistry.install(GLOBAL_TOOL_RENDER_PATCH, token);
	return {
		isOwner() {
			return patchRegistry.owns(GLOBAL_TOOL_RENDER_PATCH, token) && token.active;
		},
		shutdown() {
			token.active = false;
			// 会话结束/热重载时停掉共享动画定时器，避免回调持有旧 session 的 context。
			clearAllAnimations();
			patchRegistry.dispose(GLOBAL_TOOL_RENDER_PATCH, token);
		},
	};
}
