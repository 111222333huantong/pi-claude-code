/**
 * Compact 模式的模块级组件状态（P3 拆分）：跨 /reload 的组件跟踪、尾行索引、
 * hover 与展开入口记录、面板视口标记、展开态补丁（assistant setExpanded）。
 * 回合/视图逻辑仍在 compact-mode.ts。
 */
import {
	AssistantMessageComponent,
	CustomMessageComponent,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Spacer } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import { walkComponentTree } from "../utils/component-tree.ts";
import {
	ASSISTANT_REENTRY_KEY,
	ASSISTANT_SET_EXPANDED_KEY,
	ASSISTANT_TOGGLE_ROUND_KEY,
} from "../utils/patch-keys.ts";
import { getToolMouseTui } from "./mouse/scroll.ts";
import { refreshTranscriptComponent } from "./transcript-refresh.ts";

const COMPACT_ROUND_TAIL_KEY = Symbol.for("ccstyle.compactRoundTail");

/** compact 挂进对话区的回合尾行（摘要行与槽位卡），浏览层跳过它。 */
export function isCompactRoundTail(value: unknown): boolean {
	return Boolean(value && typeof value === "object" && (value as any)[COMPACT_ROUND_TAIL_KEY]);
}

export { COMPACT_ROUND_TAIL_KEY };

/** Pi 的 native 组件与扩展可能各持一份 pi-tui，Spacer 不能只靠 instanceof 判。 */
export function isSpacerComponent(value: any): boolean {
	return value instanceof Spacer || value?.constructor?.name === "Spacer";
}

/** 回合收尾后延迟收拢的静默期（ms）。 */
export const FOLD_SETTLE_MS = 250;
/** agent_settled 收口后回合仍 Running 的兜底重试间隔。 */
export const SETTLE_WATCHDOG_MS = 2_000;

export function isAssistantComponent(value: any): boolean {
	return value instanceof AssistantMessageComponent;
}

export function isToolComponent(value: any): boolean {
	return value instanceof ToolExecutionComponent;
}

export function isUserMessageComponent(value: any): boolean {
	return value instanceof UserMessageComponent || value instanceof SkillInvocationMessageComponent;
}

export function isTransparentComponent(value: any): boolean {
	return value instanceof CustomMessageComponent;
}

export function clearRoundAnchor(component: any): void {
	if (!component || Object.getOwnPropertyDescriptor(component, "roundAnchor")?.get) return;
	delete component.roundAnchor;
}

export function detachAssistantExpansion(component: any): void {
	if (
		typeof component?.[ASSISTANT_SET_EXPANDED_KEY] !== "function" ||
		component.setExpanded !== component[ASSISTANT_SET_EXPANDED_KEY]
	) {
		return;
	}
	delete component.setExpanded;
	delete component[ASSISTANT_SET_EXPANDED_KEY];
	delete component[ASSISTANT_TOGGLE_ROUND_KEY];
	delete component[ASSISTANT_REENTRY_KEY];
	clearRoundAnchor(component);
}

/** 供 mouse-interaction 识别可点击的 compact assistant 行（仅 compact 模式下生效）。 */
export function isCompactAssistantComponent(value: unknown): boolean {
	if (config.mode !== "compact" || !value || typeof value !== "object") return false;
	const component = value as any;
	return (
		typeof component[ASSISTANT_SET_EXPANDED_KEY] === "function" &&
		component.setExpanded === component[ASSISTANT_SET_EXPANDED_KEY]
	);
}

export const trackedAssistantComponents = new Set<any>();
export const trackedToolComponents = new Set<any>();
let hoveredAssistantComponent: any;

export function getHoveredCompactAssistant(): any {
	return hoveredAssistantComponent;
}

export function clearHoveredCompactAssistant(): void {
	hoveredAssistantComponent = undefined;
}

export function setHoveredCompactAssistant(component: any): boolean {
	if (hoveredAssistantComponent === component) return false;
	hoveredAssistantComponent = component;
	return true;
}

export type MountedRoundTail = {
	host: any;
	container: any;
	parts: any[];
	round: any;
};
export const tailByAnchor = new WeakMap<object, MountedRoundTail>();
export const mountedTails = new Set<MountedRoundTail>();

let roundToolExpansion: { markUserExpanded(tool: any): void } | undefined;

export function setCompactRoundToolExpansion(
	value: { markUserExpanded(tool: any): void } | undefined,
): void {
	roundToolExpansion = value;
}

export function markCompactRoundToolExpanded(tool: any): void {
	roundToolExpansion?.markUserExpanded(tool);
}

export function panelBoundSpacer(): any {
	return {
		render: () => [""],
		childAtRow: () => null,
		invalidate() {},
	};
}

const panelViewportBeforeExpand = new WeakSet<object>();

export function capturePanelViewport(card: any): void {
	if (!card) return;
	panelViewportBeforeExpand.add(card);
}

export function restorePanelViewport(card: any): void {
	if (!panelViewportBeforeExpand.delete(card)) return;
	const view = getToolMouseTui()?.getPrimaryScrollView?.();
	if (!view) return;
	if (typeof view.scrollTo === "function" && typeof view.scrollTop === "number") {
		view.scrollTo(view.scrollTop);
	}
}

export function ensureAssistantSetExpanded(component: any): void {
	if (
		typeof component[ASSISTANT_SET_EXPANDED_KEY] === "function" &&
		component.setExpanded === component[ASSISTANT_SET_EXPANDED_KEY]
	) {
		return;
	}
	if (typeof component.setExpanded === "function") {
		detachAssistantExpansion(component);
		if (typeof component.setExpanded === "function") return;
	}
	const installed = function (this: any, expanded: boolean) {
		if (config.mode !== "compact") {
			detachAssistantExpansion(this);
			return;
		}
		const toggleRound = this[ASSISTANT_TOGGLE_ROUND_KEY];
		if (typeof toggleRound === "function") {
			toggleRound(expanded);
			return;
		}
		this.expanded = expanded;
		if (typeof this.updateContent === "function" && this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	};
	component[ASSISTANT_SET_EXPANDED_KEY] = installed;
	component.setExpanded = installed;
}

export function collectMountedComponents(root: any): void {
	if (!root || typeof root !== "object") return;
	const assistants = new Set<any>();
	const tools = new Set<any>();
	walkComponentTree(root, (value: any) => {
		if (isAssistantComponent(value)) {
			assistants.add(value);
			if (config.mode === "compact") ensureAssistantSetExpanded(value);
		} else if (isToolComponent(value)) {
			tools.add(value);
		}
	});
	if (assistants.size > 0 || tools.size > 0) {
		trackedAssistantComponents.clear();
		trackedToolComponents.clear();
		for (const component of assistants) trackedAssistantComponents.add(component);
		for (const component of tools) trackedToolComponents.add(component);
	} else if (config.mode === "compact") {
		for (const component of trackedAssistantComponents) ensureAssistantSetExpanded(component);
	}
}

export function refreshTrackedComponents(): void {
	for (const component of [...trackedAssistantComponents]) {
		try {
			if (config.mode !== "compact") detachAssistantExpansion(component);
			refreshTranscriptComponent(component);
		} catch {
			trackedAssistantComponents.delete(component);
		}
	}
	for (const component of [...trackedToolComponents]) {
		try {
			refreshTranscriptComponent(component);
			component.invalidate?.();
		} catch {
			trackedToolComponents.delete(component);
		}
	}
}

export function refreshCompactModeComponents(root: any): void {
	collectMountedComponents(root);
}
