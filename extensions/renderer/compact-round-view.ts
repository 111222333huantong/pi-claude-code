/**
 * Compact 回合视图层（P3 拆分）：renderRoundLive / renderPanelTool / renderRound。
 * 由 compact-mode 注入回合状态与共享依赖，避免闭包耦合。
 */

import { ASSISTANT_TOGGLE_ROUND_KEY } from "../utils/patch-keys.ts";
import { compactRoundCard } from "./compact-card.ts";
import type { ContainerLookup } from "./compact-container.ts";
import {
	appendStopStatus,
	compactAssistantLineComponent,
	compactLiveSlot,
} from "./compact-live.ts";
import { hasTrailingThinking, isRunningTool } from "./compact-round-state.ts";
import {
	capturePanelViewport,
	ensureAssistantSetExpanded,
	getHoveredCompactAssistant,
	isSpacerComponent,
	panelBoundSpacer,
	restorePanelViewport,
	trackedToolComponents,
} from "./compact-state.ts";
import { OUTER_TOOLS, roundStopStatus } from "./compact-summary.ts";

export type CompactRoundViewDeps = {
	getPatch: () => any;
	passThroughAssistant: (component: any, message: any, isStreaming?: boolean) => any;
	summarize: (messages: Iterable<any>, runningActive?: boolean, round?: any) => string;
	roundMessages: (round: any) => any[];
	roundToolCallIds: (round: any) => Set<string>;
	roundHasSummaryContent: (round: any) => boolean;
	roundLive: (round: any) => boolean;
	endRound: (round: any, render?: boolean, endTimestamp?: number) => void;
	renderAssistantWithoutThinking: (component: any, message: any, isStreaming?: boolean) => any;
	collapseTools: (shouldCollapse: (tool: any) => boolean) => void;
	expandedRoundToolIds: Set<string>;
	explicitRoundToolIds: Set<string>;
	liveSlotToolIds: Set<string>;
	query?: any;
	mountRoundTail: (round: any, makeParts: (identity: any) => any[]) => void;
	unmountRoundTail: (round: any) => void;
	tailContainerStateOf: (anchor: any) => ContainerLookup;
	scheduleDeferredRound: (round: any) => void;
};

export function createCompactRoundViews(deps: CompactRoundViewDeps) {
	const patch = deps.getPatch();
	const {
		passThroughAssistant,
		summarize,
		roundMessages,
		roundToolCallIds,
		roundHasSummaryContent,
		roundLive,
		endRound,
		renderAssistantWithoutThinking,
		collapseTools,
		expandedRoundToolIds,
		explicitRoundToolIds,
		liveSlotToolIds,
		mountRoundTail,
		unmountRoundTail,
		tailContainerStateOf,
		scheduleDeferredRound,
	} = deps;

	/**
	 * live 围观态：正文 + 摘要行照折叠态渲染，只在摘要行下多一张槽位卡。
	 * - 思考：只预览最后一条仍在思考的消息，它的块是当前最新内容；
	 * - 工具：没有活动思考时才占槽位，运行中优先，否则取本回合最近的，完成也留着；
	 * - 槽位只放一个块（思考或工具），新的思考块/工具调用进来才轮换；
	 * - 本回合所有工具都由槽位卡接管，外层不再单独成行。
	 * 可见性判断只在这里发生；回合结束（renderRound 非 active）只剩槽位卡消失。
	 */
	const renderRoundLive = (
		round: any,
		stopStatus: { text: string; kind: string } | string | undefined,
		getSummary: () => string,
	): void => {
		// 仍在思考的消息 = 当前最新内容，优先占槽位。
		let previewComponent: any;
		for (const [component, message] of round.messages) {
			if (hasTrailingThinking(message)) previewComponent = component;
		}

		const thinkingKids: any[] = [];
		for (const [component, message] of round.messages) {
			if (component === previewComponent) {
				passThroughAssistant(component, message);
				const kids = Array.isArray(component.contentContainer?.children)
					? [...component.contentContainer.children]
					: [];
				component.contentContainer?.clear?.();
				// 只摘思考预览块进槽位；已收尾的思考回收进摘要行。
				for (const kid of kids) {
					if (typeof kid?.setHintHovered === "function") thinkingKids.push(kid);
				}
			}
			// text 在各消息自己的位置渲染，不随回合折叠态；非 anchor 成员的
			// 中止/错误状态仍汇总在 anchor 外层，不在成员处重复成行。
			renderAssistantWithoutThinking(
				component,
				component === round.anchor ? message : { ...message, stopReason: "stop" },
			);
		}

		const toolsById = new Map<string, any>();
		for (const tool of trackedToolComponents) {
			if (typeof tool?.toolCallId === "string") toolsById.set(tool.toolCallId, tool);
		}
		let runningTool: any;
		let lastTool: any;
		let missingTool = false;
		for (const [, message] of round.messages) {
			for (const item of Array.isArray(message?.content) ? message.content : []) {
				if (item?.type !== "toolCall" || typeof item.id !== "string") continue;
				const tool = toolsById.get(item.id);
				// edit/write 保留自己的 compact 行，不进槽位。
				if (OUTER_TOOLS.has(String(tool?.toolName ?? item.name ?? ""))) continue;
				round.liveSlotToolIds.add(item.id);
				liveSlotToolIds.add(item.id);
				// pi 的 message_update 先 updateContent 再建工具组件：这一帧计数已经算上，
				// 组件要等 updateDisplay 才能进槽位。记下来，组件一到就补画。
				if (!tool) {
					missingTool = true;
					continue;
				}
				lastTool = tool;
				if (isRunningTool(tool)) runningTool = tool;
			}
		}
		round.pendingLiveTool = missingTool;
		// 槽位单块：活动思考最新；否则本回合最近的工具（运行中原位增长，完成也留着）。
		const slotTool = thinkingKids.length > 0 ? undefined : (runningTool ?? lastTool);
		const cardItems: Array<{ child?: any; tool?: any }> = slotTool
			? [{ tool: slotTool }]
			: thinkingKids.map((child) => ({ child }));

		const anchor = round.anchor;
		const pad = Number(anchor.outputPad) || 0;
		// 摘要行与槽位卡挂回合尾行（transcript 容器内回合末尾，而非 anchor 内部）：
		// 运行中恒在可写视口底缘，收尾的 Ran for 原地落进 scrollback，不再留下
		// 被挤出视口后定格的 Running 帧。
		mountRoundTail(round, (identity) => {
			const parts: any[] = [
				compactAssistantLineComponent(identity, getSummary, deps.query, {
					isHovered: () => getHoveredCompactAssistant() === identity,
				}),
			];
			if (cardItems.length > 0) {
				parts.push(compactLiveSlot(compactRoundCard(cardItems, renderPanelTool, false, true), pad));
			}
			return parts;
		});
		appendStopStatus(anchor, stopStatus);
	};

	// 展开回合面板里的工具：公开 renderer（定义 renderShell=self）默认画折叠卡，
	// 回合展开时看不到正文。渲染期间临时置 expanded，让卡片按展开态出内容。
	const renderPanelTool = (tool: any, innerWidth: number): string[] => {
		if (tool?.toolDefinition?.renderShell !== "self" || tool.expanded === true) {
			return patch.toolOriginalRender.call(tool, innerWidth);
		}
		const previous = tool.expanded;
		tool.expanded = true;
		try {
			return patch.toolOriginalRender.call(tool, innerWidth);
		} finally {
			tool.expanded = previous;
		}
	};

	const renderRound = (round: any): void => {
		const messages = roundMessages(round);
		const stopStatus = roundStopStatus(messages);
		if (stopStatus) endRound(round);
		// Running 时每次 render 重算时长（含挂钟下限）；结束后固定。
		// 静默期内回合已收尾，摘要行直接给 Ran for，只有槽位卡多留一拍。
		const getSummary = () => summarize(roundMessages(round), round.active, round);
		const summary = getSummary();
		for (const id of round.suppressedToolIds) expandedRoundToolIds.delete(id);
		round.suppressedToolIds.clear();
		// 回合收起（或本回合不在展开态）时忘掉用户的单开选择，并把面板接管的工具一起收回：
		// 少了后一步，被点开的工具会带着自身的 expanded 落到 toolInstalledRender 的放行分支，
		// 面板一收就单独渲染成一张卡。
		if (round.anchor.expanded !== true) {
			const ids = roundToolCallIds(round);
			for (const id of ids) explicitRoundToolIds.delete(id);
			collapseTools(
				(tool) =>
					ids.has(String(tool.toolCallId ?? "")) && !OUTER_TOOLS.has(String(tool.toolName ?? "")),
			);
		}
		for (const id of round.liveSlotToolIds) liveSlotToolIds.delete(id);
		round.liveSlotToolIds.clear();
		// pendingLiveTool 留给 renderRoundLive 重算：这里清掉的话，组件刚到的那次
		// 补画会把自己的触发条件抹掉，槽位仍是空的。

		for (const [component, message] of round.messages) {
			component.lastMessage = message;
			ensureAssistantSetExpanded(component);
			// 尾行用 getter 指向 anchor；成员用同名属性，点内部工具时能认出同一回合。
			if (!Object.getOwnPropertyDescriptor(component, "roundAnchor")?.get) {
				component.roundAnchor = round.anchor;
			}
			component[ASSISTANT_TOGGLE_ROUND_KEY] = (expanded: boolean) => {
				const wasExpanded = round.anchor.expanded === true;
				if (expanded && !wasExpanded) capturePanelViewport(round.anchor);
				for (const member of round.messages.keys()) member.expanded = expanded;
				if (!expanded) {
					for (const id of round.suppressedToolIds) expandedRoundToolIds.delete(id);
					round.suppressedToolIds.clear();
				}
				renderRound(round);
				if (!expanded && wasExpanded) restorePanelViewport(round.anchor);
			};
		}

		if (round.anchor.expanded === true) {
			// 没有可汇总内容的回合不进展开态：摘要行不存在，展开只会把正文搬回回合开头。
			if (!roundHasSummaryContent(round)) {
				for (const member of round.messages.keys()) member.expanded = false;
				round.anchor.expanded = false;
			}
		}
		if (round.anchor.expanded === true) {
			// 展开内容留在摘要行那个位置：回合最后一个成员（含 write/edit）之后。
			// 放进 anchor 内部会跳到回合起点，盖到中间的 write/edit 上面。
			// anchor 未挂进 transcript 时没有这个位置，退回 anchor 内部。
			const containerState = tailContainerStateOf(round.anchor);
			const mounted = containerState.status === "found";
			const toolsById = new Map<string, any>();
			for (const tool of trackedToolComponents) {
				if (typeof tool?.toolCallId === "string") toolsById.set(tool.toolCallId, tool);
			}
			// 助手文本按原生渲染、不进面板（面板只留 thinking 与工具卡）。
			// thinking/工具卡按连续段各包一张面板；先出文本再出面板，
			// 否则消息内容里的 thinking（[thinking, text, toolCall]）会盖到文本上面。
			const anchorChildren: any[] = [];
			let cardItems: Array<{ child?: any; tool?: any }> = [];
			// 纯 spacer 串拆不开面板，还给它所在消息的组件（通常是上一个
			// text 块的前导空行）。
			const flushPanel = (spacerOwner: any = round.anchor) => {
				if (cardItems.length === 0) return;
				if (cardItems.every((item) => !item.tool && isSpacerComponent(item.child))) {
					for (const item of cardItems) {
						spacerOwner?.contentContainer?.addChild?.(item.child);
					}
				} else {
					// 面板上沿留 1 行卡外空行：面板底色与 userMessage 同色，
					// 贴在一起会看成一个块；卡内顶部再加 1 行 padding 保持上下对称。
					// 空行必须与面板同进退（childAtRow 参与面板拆分），用 panelBoundSpacer。
					anchorChildren.push(panelBoundSpacer());
					anchorChildren.push(
						compactRoundCard(
							cardItems,
							renderPanelTool,
							// 整回合展开卡：卡内工具行归 tool 组件，可单击二次展开。
							true,
						),
					);
				}
				cardItems = [];
			};
			// outside 的块（text 及其前导空行）留在各自组件上原位渲染：展开态下
			// 助手文本不跨消息搬家；它不切断面板——cardItems 跨消息延续，回合的
			// thinking/工具统一汇成末尾的一张共享面板，混排 text 不再把卡撕成几段。
			const takeChild = (component: any, child: any, outside: boolean) => {
				if (!outside) {
					cardItems.push({ child });
					return;
				}
				component.contentContainer?.addChild?.(child);
			};
			const placedToolIds = new Set<string>();
			const placeTool = (id: string, fallbackName?: string) => {
				const tool = toolsById.get(id);
				if (!tool || OUTER_TOOLS.has(String(tool.toolName ?? fallbackName ?? ""))) return;
				if (placedToolIds.has(id)) return;
				placedToolIds.add(id);
				cardItems.push({ tool });
			};
			type LocalEntry = { outside: boolean; child?: any; toolId?: string; toolName?: string };
			for (const [component, message] of round.messages) {
				passThroughAssistant(component, message);
				const kids = Array.isArray(component.contentContainer?.children)
					? [...component.contentContainer.children]
					: [];
				component.contentContainer?.clear?.();
				const cursor = { i: 0 };
				let inThinkingRun = false;
				// 本消息产出先收集再发射：文本（含其前导 Spacer）统一排在面板前面。
				const local: LocalEntry[] = [];
				const takeRun = (outside: boolean) => {
					while (cursor.i < kids.length && isSpacerComponent(kids[cursor.i])) {
						local.push({ outside, child: kids[cursor.i++] });
					}
					if (cursor.i < kids.length) local.push({ outside, child: kids[cursor.i++] });
				};
				for (const item of Array.isArray(message?.content) ? message.content : []) {
					if (item?.type === "thinking") {
						if (!String(item.thinking ?? "").trim()) continue;
						if (!inThinkingRun) {
							takeRun(false);
							inThinkingRun = true;
						}
						continue;
					}
					inThinkingRun = false;
					if (item?.type === "text" && String(item.text ?? "").trim()) {
						takeRun(true);
						continue;
					}
					if (item?.type === "toolCall" && typeof item.id === "string") {
						local.push({ outside: false, toolId: item.id, toolName: item.name });
					}
				}
				while (cursor.i < kids.length) local.push({ outside: false, child: kids[cursor.i++] });
				for (const entry of local) if (entry.outside) takeChild(component, entry.child, true);
				for (const entry of local) {
					if (entry.outside) continue;
					if (entry.toolId) placeTool(entry.toolId, entry.toolName);
					else takeChild(component, entry.child, false);
				}
			}
			for (const message of round.detachedMessages) {
				for (const item of Array.isArray(message?.content) ? message.content : []) {
					if (item?.type === "toolCall" && typeof item.id === "string") {
						placeTool(item.id, item.name);
					}
				}
			}
			const ids = roundToolCallIds(round);
			for (const id of ids) {
				round.suppressedToolIds.add(id);
				expandedRoundToolIds.add(id);
				if (!placedToolIds.has(id)) placeTool(id);
			}
			// Round 展开只打开外层卡片。普通工具保持折叠，避免长输出递归撑满屏幕；
			// 用户单独点开的（explicitRoundToolIds）不压回去。
			collapseTools(
				(tool) =>
					ids.has(String(tool.toolCallId ?? "")) &&
					!OUTER_TOOLS.has(String(tool.toolName ?? "")) &&
					!explicitRoundToolIds.has(String(tool.toolCallId ?? "")),
			);
			flushPanel();
			// anchorChildren 只剩面板件（spacer+panelBoundSpacer 都是 childAtRow 组件）：
			// 面板挂回摘要行原位，text 已在各自组件上。
			if (containerState.status === "deferred") {
				scheduleDeferredRound(round);
			} else if (mounted) {
				if (anchorChildren.length > 0) mountRoundTail(round, () => anchorChildren);
				else unmountRoundTail(round);
			} else {
				unmountRoundTail(round);
				for (const child of anchorChildren) round.anchor.contentContainer.addChild(child);
			}
			// 展开卡内工具会显示 error，外层仍挂 abort/length，避免只藏在折叠工具里。
			appendStopStatus(round.anchor, stopStatus);
			return;
		}

		if (roundLive(round)) {
			// 围观态：单一槽位卡（活动思考预览 + 当前工具），回合结束自动收回。
			renderRoundLive(round, stopStatus, getSummary);
			return;
		}

		for (const [component, message] of round.messages) {
			if (component === round.anchor) {
				renderAssistantWithoutThinking(component, message);
				// 空摘要不挂行（getter 在 Running 启动瞬间也可能短暂为空）。
				// 只剩外层卡的回合同样不挂：摘要行没有可汇总的内容。
				if ((summary || round.active) && (round.active || roundHasSummaryContent(round))) {
					mountRoundTail(round, (identity) => [
						compactAssistantLineComponent(identity, getSummary, deps.query, {
							isHovered: () => getHoveredCompactAssistant() === identity,
						}),
					]);
				} else {
					unmountRoundTail(round);
				}
				// 折叠时工具行被隐藏：abort/error/length 必须挂在摘要外层。
				appendStopStatus(component, stopStatus);
			} else {
				// 成员的 text 同样留在自己组件上；中止状态只在 anchor 外层报一次。
				renderAssistantWithoutThinking(component, { ...message, stopReason: "stop" });
			}
		}
	};

	return { renderRoundLive, renderPanelTool, renderRound };
}

export type CompactRoundViews = ReturnType<typeof createCompactRoundViews>;
