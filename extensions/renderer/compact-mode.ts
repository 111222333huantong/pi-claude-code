/**
 * Compact mode：每条含 toolCall 的 assistant message 折叠为一条逐步累加的摘要行
 * （`Ran for 8s, bash×2, read×2`），edit/write 独立标题行（`✓ write <path> (+25 -0)`），
 * 普通工具折叠时不显示独立行；展开（Ctrl+O / fullscreen 点击）时助手文本按原生渲染，
 * thinking 与工具卡装进按状态着色的面板（卡内恢复 compact-thinking/Pi 原生或专用
 * renderer）。edit/write 复用 mode=on 的 rich diff
 * 与 `editDiffCollapsedLines` / `writeDiffCollapsedLines` / `expandedPreviewMaxLines`。
 * Agent/Task 族：调用只进摘要计数，tool 卡始终折叠（避免 pending→完成高度闪动）。
 * edit/write 与 ask_user_question 留在外层：不进摘要计数，折叠态也单独成行。
 * 外层行一旦在消息里出现，当前回合就地完结（不计静默期），后续消息另起回合：
 * 摘要行因此只折叠连续的一段工具调用。收尾后本回合的外层行排在摘要行之下，
 * 摘要行覆盖的是它们之前的工具段；回合还在跑时它们留在原位，摘要行钉在可写底缘。
 * 用户消息是回合的硬边界：steer 消息插进回合中间、或上一回合没正文就收尾时，回合
 * 就地收口、后续消息另起一回合。custom 通知/summary 类组件既不是成员也不算外来行，
 * 原地留在两段之间，不打断统计也不被挪位。
 * 底部 Agents/Tasks 面板由 pi-subagents/pi-tasks 独立 widget 负责，不经 tool 卡外置。
 *
 * live 围观态（回合进行中 / 收尾静默期）：正文跟折叠态同形；摘要行与单一槽位卡
 * （`↳` + 最新的一个块：仍在增长的思考预览，或本回合最近的工具，运行中优先）挂在
 * transcript 容器的回合末尾（尾行组件，anchor 与工具卡之后、下一消息之前）。
 * 思考原地增长不轮换，只有新的思考块或工具调用进来才换槽位内容。
 * 摘要行挂末尾是刻意的：运行中它恒在可写视口底缘，收尾时原地从 Running... 翻成
 * Ran for 真实落进 scrollback；放在 anchor 内部则会被工具/diff 顶出视口后定格。
 * （anchor 未挂载进容器的独立渲染场景退回组件内旧行为。）
 *
 * 工具计数：read 按非空路径去重、其余按调用计数（首次出现顺序）；edit/write 不进摘要。
 * 时长 = 回合流逝挂钟；进行中 Running...，结束 Ran for。
 * abort/error/length 状态行挂在摘要外层，避免被折叠吞掉。
 * 最终 agent 回合摘要由 feature/agent-summary 独占（bash/read/edit（含 write）/other）。
 *
 * 补丁生命周期遵循仓库既有模式：Symbol 所有权、dispose 仅恢复仍由本安装持有的
 * 方法、重入守卫防止 /reload 后残留闭包递归。
 */
import { getAssistantMessagePrototype, getToolExecutionPrototype } from "../compat/pi-internals.ts";
import { config } from "../config/config.ts";

import {
	ASSISTANT_REENTRY_KEY,
	COMPACT_MODE_PATCH_KEY,
	COMPACT_THINKING_PATCH_KEY,
	PATCH_NAME_KEY,
	PROTOTYPE_ORIGINAL_KEY,
	patchRegistry,
} from "../utils/patch-keys.ts";
import { appendStopStatus } from "./compact-live.ts";
import { type CompactRound, createCompactRoundEngine } from "./compact-round-engine.ts";
import {
	isUsableTimestamp,
	roundHasSummaryContent as roundHasSummaryContentFn,
	roundMessages as roundMessagesFn,
	roundToolCallIds as roundToolCallIdsFn,
} from "./compact-round-state.ts";
import { createCompactRoundViews } from "./compact-round-view.ts";
import {
	clearHoveredCompactAssistant,
	clearRoundAnchor,
	detachAssistantExpansion,
	refreshTrackedComponents,
	SETTLE_WATCHDOG_MS,
	setCompactRoundToolExpansion,
	trackedAssistantComponents,
	trackedToolComponents,
} from "./compact-state.ts";
import {
	type CompactThinkingQuery,
	EDIT_WRITE_TOOLS,
	messageStopStatus,
	OUTER_TOOLS,
} from "./compact-summary.ts";
import { compactEditWriteLines } from "./compact-tool-lines.ts";
import type { WriteExecutionMetadataStore } from "./tool/diff/write-execution.ts";
import { isLiveToolCall, scheduleAnimation } from "./tool/tool-state.ts";
import { isTranscriptComponent } from "./transcript-scope.ts";

export { stripSlotHint } from "./compact-card.ts";
export {
	isCompactAssistantComponent,
	isCompactRoundTail,
	markCompactRoundToolExpanded,
	refreshCompactModeComponents,
	setHoveredCompactAssistant,
} from "./compact-state.ts";
export type { CompactThinkingQuery } from "./compact-summary.ts";
export {
	animateCompactThinkingText,
	buildMessageSummary,
	formatThoughtDuration,
	messageStopStatus,
	styleCompactThinkingText,
} from "./compact-summary.ts";

export type CompactModeHooks = {
	/** 会话事件后同步：所有权、全局展开状态、已挂载组件。 */
	sync(ctx: any): void;
	/** 重绘所有被跟踪的 assistant/tool 组件（模式切换用）。 */
	refresh(): void;
	/** compact 模式下重新认领 assistant patch（位于 compact-thinking 之上）。 */
	assertOwnership(): void;
	/** 重新渲染包含指定 toolCallId 的 assistant 消息（思考收尾时刷新）。 */
	refreshToolCallMessage(toolCallId: string | undefined): void;
	/**
	 * 会话已空闲时收尾末尾回合。回放/切换样式/重载重建之后，末尾那条消息
	 * 后面没有消息来收口；活性只问会话，不从消息形状推断。
	 */
	settleIdleRound(): void;
	/** agent 这轮跑完：收尾仍在 live 的末尾回合，别让它一直挂着 Running。 */
	settleFinishedRound(): void;
	shutdown(): void;
};

type CompactModeInstallDeps = {
	query?: CompactThinkingQuery;
	writeMetadata: WriteExecutionMetadataStore;
	/** 会话是否空闲；测试注入用，正式路径取 ctx.isIdle。 */
	isIdle?: () => boolean;
};

type CompactModePatch = {
	active: boolean;
	prototype: any;
	assistantInstalled: (...args: any[]) => any;
	assistantOriginal: (...args: any[]) => any;
	assistantNative: (...args: any[]) => any;
	toolInstalledRender: (width: number) => string[];
	toolInstalledUpdateDisplay: () => void;
	toolOriginalRender: (width: number) => string[];
	toolOriginalUpdateDisplay: () => void;
	assertAssistantOwnership: () => void;
	dispose: () => void;
};

export function installCompactMode(deps: CompactModeInstallDeps): CompactModeHooks {
	const previous = patchRegistry.get<CompactModePatch>(COMPACT_MODE_PATCH_KEY);
	if (previous) previous.dispose();

	const assistantPrototype = getAssistantMessagePrototype();
	const toolPrototype = getToolExecutionPrototype();
	// Pi 内部接口缺失：整套 compact 补丁放弃安装，回退原生渲染。
	if (!assistantPrototype || !toolPrototype) {
		return {
			sync() {},
			refresh() {},
			assertOwnership() {},
			refreshToolCallMessage() {},
			settleIdleRound() {},
			settleFinishedRound() {},
			shutdown() {},
		};
	}
	const patch: CompactModePatch = {
		active: true,
		prototype: assistantPrototype,
		assistantInstalled: undefined as any,
		assistantOriginal: assistantPrototype.updateContent,
		assistantNative: assistantPrototype.updateContent,
		toolInstalledRender: undefined as any,
		toolInstalledUpdateDisplay: undefined as any,
		toolOriginalRender: toolPrototype.render,
		toolOriginalUpdateDisplay: toolPrototype.updateDisplay,
		assertAssistantOwnership: () => {},
		dispose: () => {},
	};

	const passThroughAssistant = (component: any, message: any, isStreaming?: boolean): any => {
		const self = component as any;
		if (self[ASSISTANT_REENTRY_KEY] === patch)
			return patch.assistantNative.call(component, message, isStreaming);
		self[ASSISTANT_REENTRY_KEY] = patch;
		try {
			return patch.assistantOriginal.call(component, message, isStreaming);
		} finally {
			delete self[ASSISTANT_REENTRY_KEY];
		}
	};

	const roundMessages = (round: CompactRound): any[] => roundMessagesFn(round);
	const roundToolCallIds = (round: CompactRound): Set<string> => roundToolCallIdsFn(round);
	const roundHasSummaryContent = (round: CompactRound): boolean =>
		roundHasSummaryContentFn(round, OUTER_TOOLS);

	const engine = createCompactRoundEngine({
		getPatch: () => patch,
		passThroughAssistant,
		query: deps.query,
		writeMetadata: deps.writeMetadata,
		isIdle: deps.isIdle,
		renderRound: (round: CompactRound) => views.renderRound(round),
		renderRoundLive: (round: CompactRound, stopStatus: any, getSummary: () => string) =>
			views.renderRoundLive(round, stopStatus, getSummary),
	});
	const {
		requestRender,
		roundLive,
		summarize,
		finalizeRound,
		endRound,
		sealRound,
		flushSettle,
		renderAssistantWithoutThinking,
		collapseTools,
		tailContainerStateOf,
		scheduleDeferredRound,
		unmountRoundTail,
		joinableActiveRound,
		joinOrCreateRound,
		syncTailForTool,
		mountRoundTail,
		finishRound,
		sweepOrphanTails,
		resetRounds,
		settleTrailingRound,
		setUiRef,
		setIdleRef,
		nextSettleGeneration,
		isSettleGeneration,
	} = engine;

	const views = createCompactRoundViews({
		getPatch: () => patch,
		passThroughAssistant,
		query: deps.query,
		summarize,
		roundMessages,
		roundToolCallIds,
		roundHasSummaryContent,
		roundLive,
		endRound,
		renderAssistantWithoutThinking,
		collapseTools,
		expandedRoundToolIds: engine.expandedRoundToolIds,
		explicitRoundToolIds: engine.explicitRoundToolIds,
		liveSlotToolIds: engine.liveSlotToolIds,
		mountRoundTail,
		unmountRoundTail,
		tailContainerStateOf,
		scheduleDeferredRound,
	});
	const renderRound = (round: CompactRound): void => views.renderRound(round);

	patch.assistantInstalled = function (this: any, message: any, isStreaming?: boolean) {
		const self = this as any;
		// 同 compact-thinking：isStreaming 丢失 → mermaid 流式误渲染来回闪。
		if (isStreaming !== undefined) self.isStreaming = isStreaming;
		if (self[ASSISTANT_REENTRY_KEY] === patch) {
			return patch.assistantNative.call(this, message, isStreaming);
		}
		self.lastMessage = message;
		// 浏览层副本：不进回合跟踪，按原生方式渲染完整消息。
		if (isTranscriptComponent(this)) return passThroughAssistant(this, message, isStreaming);
		trackedAssistantComponents.add(this);
		if (!patch.active || config.mode !== "compact") {
			return passThroughAssistant(this, message, isStreaming);
		}
		if (!self.contentContainer || typeof self.contentContainer.clear !== "function") {
			return passThroughAssistant(this, message, isStreaming);
		}

		const content = Array.isArray(message?.content) ? message.content : [];
		const hasToolCalls = content.some((item: any) => item?.type === "toolCall");
		const hasOuterToolCall = content.some(
			(item: any) => item?.type === "toolCall" && OUTER_TOOLS.has(String(item?.name ?? "")),
		);
		const hasInnerToolCall = content.some(
			(item: any) => item?.type === "toolCall" && !OUTER_TOOLS.has(String(item?.name ?? "")),
		);
		const hasThinkingContent = content.some(
			(item: any) => item?.type === "thinking" && String(item?.thinking ?? "").trim(),
		);
		const hasText = content.some(
			(item: any) => item?.type === "text" && typeof item.text === "string" && item.text.trim(),
		);
		self.hasToolCalls = hasToolCalls;

		if (hasToolCalls) {
			let round = engine.roundByComponent.get(this);
			if (!round) {
				// 外层行打断摘要段：本条消息带外层调用且可并入活动回合时，旧回合就地
				// 完结（不走静默期）。外层独段（edit-only 消息）不并段也不建段——它没有
				// 可汇总内容，建段只会挂空摘要行；摘要行落在这一行之前就够了。
				const joinable = joinableActiveRound(this);
				if (joinable && hasOuterToolCall && !hasInnerToolCall && !hasThinkingContent) {
					joinable.outerSealed = true;
					sealRound(joinable, message?.timestamp);
					return passThroughAssistant(this, message);
				}
				if (hasInnerToolCall || hasThinkingContent) {
					// 本条消息是否带 text 不是回合边界：pi 流式协议里同一条
					// assistant 消息会以 text+toolCall、toolCall-only 反复到达。
					// 只在「组件未挂进任何回合」时并入 engine.activeRound；被用户消息
					// 隔开（steer/上回合没正文）时由 joinOrCreateRound 收尾另起。
					round = joinOrCreateRound(this, message);
					engine.roundByComponent.set(this, round);
					round.messages.set(this, message);
					if (isUsableTimestamp(message.timestamp) && message.timestamp < round.startedAt) {
						round.startedAt = message.timestamp;
					}
					if (hasOuterToolCall) {
						// 本条消息自带外层调用：它就是本段的最后一格，后续消息另起一段。
						round.outerSealed = true;
						sealRound(round, message?.timestamp);
						return undefined;
					}
					renderRound(round);
					return undefined;
				}
				// 外层独段、又没有可并入的活动回合：不建回合，text/工具各归其位。
				if (engine.activeRound) finishRound(engine.activeRound, message?.timestamp);
				return passThroughAssistant(this, message);
			}
			if (hasOuterToolCall && !round.outerSealed && roundLive(round)) {
				// 消息入段后流式增长才冒出外层调用（先 thinking 后 toolCall）：
				// 就地封口所在段，本条消息按消息级归属留在原段，后续消息另起一段。
				// 不能拿 round.messages 里的上一份消息判「是否新增」：流式消息的
				// content 是同一个数组实例，外层调用一出现上一份也就有了。
				round.outerSealed = true;
				sealRound(round, message?.timestamp);
			}
			round.messages.set(this, message);
			if (isUsableTimestamp(message.timestamp) && message.timestamp < round.startedAt) {
				round.startedAt = message.timestamp;
			}
			renderRound(round);
			return undefined;
		}

		if (hasText) {
			const round = engine.roundByComponent.get(this);
			const previousMessage = round?.messages.get(this);
			// 消息还在流式时正文不是回合边界：同一条消息常常先出正文、再出 toolCall，
			// 这时收尾会在下一帧另起一条摘要行，一段工作被拆成两条。
			// 正文先按成员渲染，等消息收尾（isStreaming=false）再判。
			if (round && previousMessage && self.isStreaming === true) {
				round.messages.set(this, message);
				renderRound(round);
				return undefined;
			}
			if (round && previousMessage && (round.anchor !== this || round.messages.size > 1)) {
				// 最终回答开始后，当前组件恢复原生文本；它已完成的 thinking
				// 留在上一轮摘要中，避免再次生成独立 Thought 行。
				round.messages.delete(this);
				clearRoundAnchor(this);
				round.detachedMessages.push(previousMessage);
				engine.roundByComponent.delete(this);
				finishRound(round, message.timestamp);
				return renderAssistantWithoutThinking(this, message);
			}
			if (round) {
				// 围观态下 anchor 还挂着槽位卡，必须重绘才能收回。
				endRound(round, true, message.timestamp);
				engine.roundByComponent.delete(this);
				clearRoundAnchor(this);
				return passThroughAssistant(this, message);
			}
			if (engine.activeRound) finishRound(engine.activeRound, message.timestamp);
			return renderAssistantWithoutThinking(this, message);
		}

		const hasThinking = content.some((item: any) => item?.type === "thinking");
		if (hasThinking) {
			let round = engine.roundByComponent.get(this);
			if (!round) {
				round = joinOrCreateRound(this, message);
				engine.roundByComponent.set(this, round);
			}
			round.messages.set(this, message);
			if (isUsableTimestamp(message.timestamp) && message.timestamp < round.startedAt) {
				round.startedAt = message.timestamp;
			}
			renderRound(round);
			return undefined;
		}

		// 无可见内容的 abort/error/length：直接外层状态行，并结束进行中的回合。
		const loneStatus = messageStopStatus(message);
		if (loneStatus) {
			if (engine.activeRound) finishRound(engine.activeRound, message.timestamp);
			self.contentContainer.clear();
			appendStopStatus(this, loneStatus);
			return undefined;
		}

		self.contentContainer.clear();
		return undefined;
	};

	patch.toolInstalledRender = function (this: any, width: number) {
		if (!patch.active || config.mode !== "compact" || isTranscriptComponent(this)) {
			return patch.toolOriginalRender.call(this, width);
		}
		const name = String(this.toolName ?? "");
		if (OUTER_TOOLS.has(name)) {
			// edit/write 走 compact 自己的 rich diff；ask_user_question 走 default 模式的专用渲染。
			// 两者都留在外层，不进摘要、不进展开面板。
			if (EDIT_WRITE_TOOLS.has(name)) {
				const pending = !this.result || this.isPartial === true;
				// 等待窗口（声明流式中或等待派发）也要转，否则这一行冻在第一帧。
				if (pending && (this.executionStarted || isLiveToolCall(this.toolCallId)))
					scheduleAnimation(this);
				return compactEditWriteLines(this, width, deps.writeMetadata);
			}
			return patch.toolOriginalRender.call(this, width);
		}
		// Agent/Task 等同普通工具：折叠不外置（live 面板走独立 widget）。
		if (engine.expandedRoundToolIds.has(String(this.toolCallId ?? ""))) return [];
		// live 围观态：本回合工具交由槽位卡内联渲染，外层不再单独成行，
		// 卡片因此不会随工具完成反复挂载/卸载。
		if (engine.liveSlotToolIds.has(String(this.toolCallId ?? ""))) return [];
		// 普通工具折叠时不显示独立行（摘要行已统计），独立展开走原 renderer。
		if (this.expanded === true) {
			return patch.toolOriginalRender.call(this, width);
		}
		return [];
	};

	patch.toolInstalledUpdateDisplay = function (this: any) {
		// 浏览层副本：不受回合展开规则约束，也不进组件跟踪。
		if (isTranscriptComponent(this)) return patch.toolOriginalUpdateDisplay.call(this);
		const id = String(this.toolCallId ?? "");
		if (
			patch.active &&
			config.mode === "compact" &&
			(engine.expandedRoundToolIds.has(id) || engine.liveSlotToolIds.has(id))
		) {
			// 用户点开的保留展开；其余（含全局展开、live 槽位接管的）继续强制折叠。
			// 槽位卡在消息更新时就接管了 id，组件后到时 setExpanded 会把它翻开，外层多出一张卡。
			if (this.expanded !== true) engine.explicitRoundToolIds.delete(id);
			else if (!engine.explicitRoundToolIds.has(id)) this.expanded = false;
		}
		const result = patch.toolOriginalUpdateDisplay.call(this);
		if (!patch.active) return result;
		trackedToolComponents.add(this);
		if (config.mode === "compact") syncTailForTool(id);
		return result;
	};

	patch.assertAssistantOwnership = () => {
		// compact 必须在外层：从 compact-thinking 包装器认领，或收回 mode=on/off
		// 时主动释放给 original/native 的所有权。未知外部包装器不抢，避免递归。
		if (!patch.active || assistantPrototype.updateContent === patch.assistantInstalled) return;
		const current = assistantPrototype.updateContent;
		if ((current as any)[COMPACT_THINKING_PATCH_KEY] === true) {
			patch.assistantOriginal = current;
			assistantPrototype.updateContent = patch.assistantInstalled;
			return;
		}
		if (current === patch.assistantOriginal || current === patch.assistantNative) {
			assistantPrototype.updateContent = patch.assistantInstalled;
		}
	};

	(patch.assistantInstalled as any)[PROTOTYPE_ORIGINAL_KEY] = patch.assistantNative;
	(patch.assistantInstalled as any)[PATCH_NAME_KEY] = "compact";

	patch.dispose = () => {
		if (!patch.active) return;
		patch.active = false;
		setCompactRoundToolExpansion(undefined);
		if (assistantPrototype.updateContent === patch.assistantInstalled) {
			assistantPrototype.updateContent = patch.assistantOriginal;
		}
		if (toolPrototype.render === patch.toolInstalledRender) {
			toolPrototype.render = patch.toolOriginalRender;
		}
		if (toolPrototype.updateDisplay === patch.toolInstalledUpdateDisplay) {
			toolPrototype.updateDisplay = patch.toolOriginalUpdateDisplay;
		}
		patchRegistry.dispose(COMPACT_MODE_PATCH_KEY, patch);
		for (const component of trackedAssistantComponents) detachAssistantExpansion(component);
		trackedAssistantComponents.clear();
		trackedToolComponents.clear();
		clearHoveredCompactAssistant();
		resetRounds();
	};

	assistantPrototype.updateContent = patch.assistantInstalled;
	toolPrototype.render = patch.toolInstalledRender;
	toolPrototype.updateDisplay = patch.toolInstalledUpdateDisplay;
	patchRegistry.install(COMPACT_MODE_PATCH_KEY, patch);

	const syncGlobalExpanded = (ctx: any): void => {
		let globalExpanded = false;
		try {
			globalExpanded = ctx?.ui?.getToolsExpanded?.() === true;
		} catch {
			// 测试或无 UI 上下文时保持折叠。
		}
		for (const component of trackedAssistantComponents) component.expanded = globalExpanded;
		for (const component of trackedToolComponents) component.expanded = globalExpanded;
	};

	return {
		sync(ctx: any) {
			if (!patch.active) return;
			setUiRef(ctx?.ui);
			if (typeof ctx?.isIdle === "function") setIdleRef(() => ctx.isIdle() === true);
			resetRounds();
			// 始终保持补丁在链上：mode=on/off 走 passThrough，仍写入 lastMessage
			// 与 tracked 集合，这样 /ccstyle 切回 compact 时不必 /reload。
			patch.assertAssistantOwnership();
			if (config.mode === "compact") syncGlobalExpanded(ctx);
			else clearHoveredCompactAssistant();
			refreshTrackedComponents();
			sweepOrphanTails();
			settleTrailingRound();
		},
		refresh() {
			if (!patch.active) return;
			resetRounds();
			patch.assertAssistantOwnership();
			if (config.mode !== "compact") clearHoveredCompactAssistant();
			refreshTrackedComponents();
			sweepOrphanTails();
			settleTrailingRound();
		},
		assertOwnership() {
			if (!patch.active) return;
			patch.assertAssistantOwnership();
		},
		refreshToolCallMessage(toolCallId: string | undefined) {
			if (!patch.active || typeof toolCallId !== "string" || !toolCallId) return;
			let refreshed = false;
			for (const component of [...trackedAssistantComponents]) {
				const message = component.lastMessage;
				const contains =
					Array.isArray(message?.content) &&
					message.content.some((item: any) => item?.type === "toolCall" && item.id === toolCallId);
				if (!contains) continue;
				try {
					component.updateContent?.(message);
					refreshed = true;
				} catch {
					trackedAssistantComponents.delete(component);
				}
			}
			if (refreshed) requestRender();
		},
		settleIdleRound() {
			if (!patch.active || config.mode !== "compact") return;
			settleTrailingRound();
		},
		settleFinishedRound() {
			if (!patch.active || config.mode !== "compact") return;
			let changed = engine.pendingFoldRounds.size > 0;
			// agent_end 是终态：已进入静默期的回合立即归位，避免旧槽位残留。
			flushSettle();
			const round = engine.activeRound;
			if (round) {
				// 活已完成则立即定稿；仍有 live work 时 finalizeRound 会保留 Running。
				const finalized = finalizeRound(round);
				renderRound(round);
				changed = true;
				if (!finalized) {
					// 丢失结束事件时兜底重试；真实结束仍由 live-work 检查把关。
					const generation = nextSettleGeneration();
					const stuck = round;
					setTimeout(() => {
						if (!patch.active || !isSettleGeneration(generation)) return;
						if (stuck.active || stuck.endRequest !== undefined) {
							finalizeRound(stuck);
							renderRound(stuck);
							requestRender();
							if (stuck.active || stuck.endRequest !== undefined) return;
						}
					}, SETTLE_WATCHDOG_MS).unref?.();
				}
			}
			if (changed) requestRender();
		},
		shutdown() {
			patch.dispose();
		},
	};
}
