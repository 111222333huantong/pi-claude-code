/**
 * Compact 回合状态机与尾行管理（P3 拆分）：回合生命周期、静默期与收尾、
 * 尾行挂载与归位、live 槽位与展开面板渲染入口。视图由 compact-mode 注入。
 */
import { config } from "../config/config.ts";
import { subscribeTicker } from "../feature/shell/spinner-ticker.ts";
import { walkComponentTree } from "../utils/component-tree.ts";
import { ASSISTANT_TOGGLE_ROUND_KEY, TOOL_GROUPING_PARENT_KEY } from "../utils/patch-keys.ts";
import { isRunningTool, isUsableTimestamp } from "./compact-round-state.ts";
import {
	COMPACT_ROUND_TAIL_KEY,
	ensureAssistantSetExpanded,
	FOLD_SETTLE_MS,
	isTransparentComponent,
	isUserMessageComponent,
	type MountedRoundTail,
	mountedTails,
	setCompactRoundToolExpansion,
	tailByAnchor,
	trackedToolComponents,
} from "./compact-state.ts";
import { buildMessagesSummary, OUTER_TOOLS } from "./compact-summary.ts";
import { getToolMouseTui } from "./mouse/scroll.ts";
import { isLiveToolCall } from "./tool/tool-state.ts";

export type CompactRound = {
	anchor: any;
	messages: Map<any, any>;
	detachedMessages: any[];
	active: boolean;
	suppressedToolIds: Set<string>;
	/** live 槽位内联渲染的工具 id；回合结束时随槽位一起交还外层。 */
	liveSlotToolIds: Set<string>;
	/** 收尾后的静默期截止时间戳；期间仍按围观态渲染，到点才收拢。 */
	settleUntil?: number;
	/** 已请求收尾但回合还有活干（消息仍在流式、工具还在跑）：活干完再兑现。 */
	endRequest?: { endTimestamp?: number };
	/** 段内已冒出外层调用（edit/write/ask）：本段到此为止，不再并入后续消息。 */
	outerSealed?: boolean;
	/** 消息已有 toolCall、工具组件还没到：等它一 updateDisplay 就重画槽位。 */
	pendingLiveTool?: boolean;
	foldTimer?: ReturnType<typeof setTimeout>;
	/** 回合挂钟起点，保证 Running 时长连续递增。 */
	startedAt: number;
	/** 本进程看见回合的挂钟起点。消息 timestamp 不随工具执行前进。 */
	wallStartedAt: number;
	endedAt?: number;
	/** 回合尾行（摘要 + live 槽位），挂在 transcript 容器的回合末尾。 */
	tail?: MountedRoundTail;
};

export type CompactRoundEngineDeps = {
	getPatch: () => any;
	passThroughAssistant: (component: any, message: any, isStreaming?: boolean) => any;
	query?: any;
	writeMetadata: any;
	isIdle?: () => boolean;
	renderRound: (round: CompactRound) => void;
	renderRoundLive: (
		round: CompactRound,
		stopStatus: { text: string; kind: string } | string | undefined,
		getSummary: () => string,
	) => void;
};

export function createCompactRoundEngine(deps: CompactRoundEngineDeps) {
	const patch = deps.getPatch();
	const passThroughAssistant = deps.passThroughAssistant;
	const { renderRound } = deps;
	const roundMessages = (round: CompactRound): any[] => [
		...round.messages.values(),
		...round.detachedMessages,
	];
	const roundToolCallIds = (round: CompactRound): Set<string> => {
		const ids = new Set<string>();
		for (const message of roundMessages(round)) {
			for (const item of Array.isArray(message?.content) ? message.content : []) {
				if (item?.type === "toolCall" && typeof item.id === "string") ids.add(item.id);
			}
		}
		return ids;
	};
	const _roundHasSummaryContent = (round: CompactRound): boolean => {
		for (const message of roundMessages(round)) {
			for (const item of Array.isArray(message?.content) ? message.content : []) {
				if (item?.type === "thinking" && String(item.thinking ?? "").trim()) return true;
				if (
					item?.type === "toolCall" &&
					typeof item.name === "string" &&
					!OUTER_TOOLS.has(item.name)
				) {
					return true;
				}
			}
		}
		return false;
	};
	const isOuterToolRow = (ids: Set<string>, value: any): boolean =>
		typeof value?.toolCallId === "string" &&
		ids.has(value.toolCallId) &&
		OUTER_TOOLS.has(String(value.toolName ?? ""));
	const roundMemberMatcher = (round: CompactRound): ((value: any) => boolean) => {
		const ids = roundToolCallIds(round);
		const matchesTool = (value: any): boolean =>
			typeof value?.toolCallId === "string" && ids.has(value.toolCallId);
		return (value: any): boolean =>
			round.messages.has(value) ||
			matchesTool(value) ||
			(Array.isArray(value?.children) && value.children.some(matchesTool));
	};

	/** agent_settled 后 settle watchdog 的代数：同回合多次 settle 只认最新一拍。 */
	let settleGeneration = 0;
	let activeRound: CompactRound | undefined;
	let roundByComponent = new WeakMap<object, CompactRound>();
	/** 本 pass 建起的回合（含被收编的）：清扫孤儿尾行的在册名单。 */
	const liveRounds = new Set<CompactRound>();
	const expandedRoundToolIds = new Set<string>();
	/** 用户显式点开的 round 内工具；强制折叠不压回这些 id。 */
	const explicitRoundToolIds = new Set<string>();
	const liveSlotToolIds = new Set<string>();
	const pendingFoldRounds = new Set<CompactRound>();
	let uiRef: { requestRender?: (force?: boolean) => void } | undefined;
	const requestRender = (): void => {
		try {
			// ExtensionUIContext 没有 requestRender；更新真实 TUI，保留 fullscreen 差分绘制。
			const tui = getToolMouseTui();
			if (typeof tui?.requestRender === "function") tui.requestRender();
			else uiRef?.requestRender?.();
		} catch {
			/* 无 UI 或会话已失效 */
		}
	};
	let roundTickUnsubscribe: (() => void) | null = null;
	let lastRoundTickAt = 0;
	/** round 摘要秒级时钟 + Running 扫光节奏（250ms，自备 tick 改走共享时钟）。 */
	const ROUND_TICK_INTERVAL_MS = 250;
	let idleRef: (() => boolean) | undefined = deps.isIdle;

	/** 本进程见过的回合：活动回合、本次 pass 建起的、收尾静默期的、还挂着尾行的。 */
	const allRounds = (): CompactRound[] => {
		const rounds = new Set<CompactRound>();
		if (activeRound) rounds.add(activeRound);
		for (const round of liveRounds) rounds.add(round);
		for (const round of pendingFoldRounds) rounds.add(round);
		for (const tail of mountedTails) {
			const round = tail.round as CompactRound | undefined;
			if (round) rounds.add(round);
		}
		return [...rounds];
	};

	/** 会话是否空闲：回合活性的事实来源，取不到就当没空闲（宁可保留 Running）。 */
	const sessionIdle = (): boolean => {
		try {
			return idleRef?.() === true;
		} catch {
			return false;
		}
	};

	const roundWallMs = (round: CompactRound): number => {
		const end = round.active ? Date.now() : (round.endedAt ?? Date.now());
		return Math.max(1, end - round.startedAt);
	};

	const summarize = (messages: Iterable<any>, runningActive?: boolean, round?: CompactRound) =>
		buildMessagesSummary(
			messages,
			deps.query,
			runningActive,
			round ? roundWallMs(round) : undefined,
		);

	const stopRoundTick = (): void => {
		roundTickUnsubscribe?.();
		roundTickUnsubscribe = null;
	};

	/** 还有回合要盯就得继续 tick：活动回合的时长要跳，挂起的收尾请求要等活干完。 */
	const roundTickNeeded = (): boolean => {
		for (const round of allRounds()) {
			if (round.active || round.endRequest !== undefined) return true;
		}
		return false;
	};

	// 自备 tick：getter 在 render 重算挂钟；兼驱动 Running 扫光（setCompactSummaryActive）。
	// 走 90ms 共享时钟（累计满 250ms 行动一次），不再自建定时器。
	const ensureRoundTick = (): void => {
		if (roundTickUnsubscribe) return;
		lastRoundTickAt = Date.now();
		roundTickUnsubscribe = subscribeTicker(() => {
			if (!patch.active || !roundTickNeeded()) {
				stopRoundTick();
				return;
			}
			const now = Date.now();
			if (now - lastRoundTickAt < ROUND_TICK_INTERVAL_MS) return;
			lastRoundTickAt = now;
			for (const round of allRounds()) retryDeferredFinalize(round);
			settleStrandedRounds();
			requestRender();
		});
	};

	/** 围观中：活动回合，或收尾静默期还没走完的回合（槽位卡仍挂在屏幕上）。 */
	const roundLive = (round: CompactRound): boolean =>
		round.active || (round.settleUntil !== undefined && Date.now() < round.settleUntil);

	const clearFoldTimer = (round: CompactRound): void => {
		if (round.foldTimer !== undefined) {
			clearTimeout(round.foldTimer);
			round.foldTimer = undefined;
		}
		round.settleUntil = undefined;
		pendingFoldRounds.delete(round);
	};

	/** 结束回合活动态；不做任何重绘。更晚的消息 timestamp 用来保住回放时长；
	 * 同一条消息的 timestamp 不动，活回合改用本进程挂钟，避免把历史 timestamp 收到「现在」。
	 * 回合还有活干时只记下收尾请求：提前翻成 Ran for 会把仍在跑的工具报成已结束。 */
	const finalizeRound = (round: CompactRound, endTimestamp?: number): boolean => {
		clearFoldTimer(round);
		if (roundHasLiveWork(round)) {
			round.endRequest ??= { endTimestamp };
			return false;
		}
		round.endRequest = undefined;
		round.active = false;
		if (round.endedAt === undefined) {
			let fallback = 0;
			for (const message of roundMessages(round)) {
				if (isUsableTimestamp(message?.timestamp) && message.timestamp > fallback) {
					fallback = message.timestamp;
				}
			}
			const stamped = isUsableTimestamp(endTimestamp) ? endTimestamp : fallback;
			if (stamped > round.startedAt) round.endedAt = stamped;
			else if (typeof round.wallStartedAt === "number") {
				round.endedAt = round.startedAt + Math.max(0, Date.now() - round.wallStartedAt);
			} else round.endedAt = Math.max(round.startedAt, Date.now());
		}
		if (activeRound === round) {
			activeRound = undefined;
			// 还有回合在跑（另一个活动回合或挂起的收尾）：扫光与 tick 不能跟着一起停。
			const stillLive = roundTickNeeded();
			deps.query?.setCompactSummaryActive?.(stillLive);
			if (!stillLive) stopRoundTick();
		}
		return true;
	};

	/**
	 * 结束回合活动态；render=true 时走静默期，延迟 FOLD_SETTLE_MS 再收拢。
	 * 分组语义不受影响：activeRound 立即让位，新消息不会被并进已收尾的回合。
	 * 还有活干时整段跳过：回合保持 live，等活干完再收尾。
	 */
	const endRound = (round: CompactRound, render = false, endTimestamp?: number): void => {
		const wasActive = round.active;
		if (!finalizeRound(round, endTimestamp)) return;
		if (!render || !wasActive) {
			if (render) renderRound(round);
			return;
		}
		if (round.foldTimer !== undefined) return;
		round.settleUntil = Date.now() + FOLD_SETTLE_MS;
		pendingFoldRounds.add(round);
		round.foldTimer = setTimeout(() => {
			round.foldTimer = undefined;
			round.settleUntil = undefined;
			pendingFoldRounds.delete(round);
			if (!patch.active) return;
			renderRound(round);
			requestRender();
		}, FOLD_SETTLE_MS);
	};

	/**
	 * 兑现挂起的收尾请求：活干完了当场收尾并重绘，摘要行从 Running 翻成 Ran for。
	 * 挂在工具收尾与 tick 上，不另建定时器。
	 */
	const retryDeferredFinalize = (round: CompactRound): boolean => {
		const request = round.endRequest;
		if (!request || roundHasLiveWork(round)) return false;
		endRound(round, true, request.endTimestamp);
		renderRound(round);
		return true;
	};

	/**
	 * 外层行（edit/write/ask）切出的段落封口：跳过静默期直接定稿。
	 * 静默期是为"正文 token 先于 toolCall 到达"的双重转场准备的；外层边界
	 * 出现时摘要段内容已完整，立即收拢让 Ran for 当场落位，槽位卡一并撤走。
	 * 本回合还有工具在跑时只挂起收尾：摘要行继续 Running，活干完再定稿。
	 */
	const sealRound = (round: CompactRound, endTimestamp?: number): void => {
		finalizeRound(round, endTimestamp);
		renderRound(round);
	};

	/** 新回合接替时立即收掉还在静默期的回合，把两次转场并成一次。 */
	const flushSettle = (): void => {
		for (const round of [...pendingFoldRounds]) {
			clearFoldTimer(round);
			renderRound(round);
		}
	};

	const renderAssistantWithoutThinking = (
		component: any,
		message: any,
		isStreaming?: boolean,
	): any => {
		const content = Array.isArray(message?.content) ? message.content : [];
		const result = passThroughAssistant(
			component,
			{
				...message,
				content: content.filter((item: any) => item?.type !== "thinking"),
			},
			isStreaming,
		);
		component.lastMessage = message;
		return result;
	};

	/** compact 只允许单开：收回一张工具卡的展开态。 */
	const collapseTool = (tool: any): void => {
		if (typeof tool?.setExpanded === "function") tool.setExpanded(false);
		else {
			tool.expanded = false;
			tool.updateDisplay?.();
		}
	};

	/** 按条件收回已展开的工具卡。 */
	const collapseTools = (shouldCollapse: (tool: any) => boolean): void => {
		for (const tool of trackedToolComponents) {
			if (tool.expanded === true && shouldCollapse(tool)) collapseTool(tool);
		}
	};

	const markRoundToolUserExpanded = (tool: any): void => {
		const id = String(tool?.toolCallId ?? "");
		if (!id || !expandedRoundToolIds.has(id)) return;
		for (const other of trackedToolComponents) {
			const otherId = String(other?.toolCallId ?? "");
			if (other === tool || !expandedRoundToolIds.has(otherId) || other.expanded !== true) continue;
			explicitRoundToolIds.delete(otherId);
			collapseTool(other);
		}
		explicitRoundToolIds.add(id);
	};
	setCompactRoundToolExpansion({ markUserExpanded: markRoundToolUserExpanded });

	/**
	 * 回合还有活干：成员消息仍在流式，或本回合的工具还没拿到最终结果。
	 * 收尾要么按事实等活干完，要么摘要行就会把仍在跑的工具报成 Ran for。
	 * pendingLiveTool 是「toolCall 已写进消息、组件还没挂上」的空窗：流停了也要等它合上。
	 * 只在 renderRoundLive 里按缺组件重算；空闲回放不会再补组件，不因此停在 Running。
	 */
	const roundHasLiveWork = (round: CompactRound): boolean => {
		if (round.pendingLiveTool && !sessionIdle()) return true;
		for (const component of round.messages.keys()) {
			if (component?.isStreaming === true) return true;
		}
		const ids = roundToolCallIds(round);
		if (ids.size === 0) return false;
		for (const tool of trackedToolComponents) {
			const id = tool?.toolCallId;
			if (typeof id !== "string" || !ids.has(id)) continue;
			if (isRunningTool(tool)) return true;
			// 组件已挂上、还没 markExecutionStarted：声明期 id 仍在等派发。
			if (!sessionIdle() && isLiveToolCall(id) && (!tool.result || tool.isPartial === true)) {
				return true;
			}
		}
		return false;
	};

	/**
	 * anchor 所在的 transcript 容器（pi chatContainer）。
	 * 优先走分组补丁在 addChild 时挂的父指针；没有则沿 tui 组件树找直属父容器。
	 */
	const tailContainerOf = (anchor: any): any => {
		const keyed = anchor?.[TOOL_GROUPING_PARENT_KEY];
		if (keyed && Array.isArray(keyed.children) && keyed.children.includes(anchor)) {
			return keyed;
		}
		let found: any;
		walkComponentTree(getToolMouseTui(), (value: any) => {
			if (found) return false;
			if (Array.isArray(value?.children) && value.children.includes(anchor)) {
				found = value;
				return false;
			}
			return undefined;
		});
		return found;
	};

	/** 组件在树里的直属父容器。TUI 切换/reparent 后缓存的 container 会过期。 */
	const containerOfHost = (host: any): any => {
		let found: any;
		walkComponentTree(getToolMouseTui(), (value: any) => {
			if (found) return false;
			if (Array.isArray(value?.children) && value.children.includes(host)) {
				found = value;
				return false;
			}
			return undefined;
		});
		return found;
	};

	/**
	 * 新组件与回合已有成员之间是否隔着一条用户消息。隔着就说明这是下一回合的内容：
	 * steer 消息插进了回合中间，或上一回合没有正文就收尾、用户又问了新问题。
	 * 组件还没挂进容器时判断不了，按不隔开处理（会话重放的 refresh 会再求值一次）。
	 */
	const crossesUserMessage = (round: CompactRound, component: any): boolean => {
		const container = tailContainerOf(round.anchor);
		const children = container?.children;
		if (!Array.isArray(children)) return false;
		const index = children.indexOf(component);
		if (index < 0) return false;
		const isMember = roundMemberMatcher(round);
		for (let i = index - 1; i >= 0; i--) {
			if (isMember(children[i])) return false;
			if (isUserMessageComponent(children[i])) return true;
		}
		return false;
	};

	/**
	 * 可以并入的活动回合。被用户消息隔开时返回 undefined，调用方收掉旧回合另起一个，
	 * 保证回合不跨用户消息——否则区间里的用户消息会被当成外来行挪到回合末尾之后。
	 */
	const joinableActiveRound = (component: any): CompactRound | undefined =>
		activeRound && !crossesUserMessage(activeRound, component) ? activeRound : undefined;

	/** 取并入目标；旧回合被用户消息隔开时先收尾（静默期一转场，新回合立即接手）。 */
	const joinOrCreateRound = (component: any, message: any): CompactRound => {
		const joinable = joinableActiveRound(component);
		if (!joinable && activeRound) finishRound(activeRound, message?.timestamp);
		return joinable ?? createRound(component, message);
	};

	/** 尾行实际所在容器；缓存的 container 过期时按树找回来。 */
	const tailHostContainer = (tail: MountedRoundTail): any =>
		containerOfHost(tail.host) ??
		(tail.container?.children?.includes?.(tail.host) === true ? tail.container : undefined);

	/** 摘尾行：按实际所在容器摘，避免缓存过期时摘了个空、行留在树上。 */
	const removeTailHost = (tail: MountedRoundTail): void => {
		tailHostContainer(tail)?.removeChild?.(tail.host);
	};

	const ensureTailHost = (round: CompactRound): MountedRoundTail => {
		if (round.tail) return round.tail;
		// 同一 anchor 上残留的旧回合尾行（reset/重组后建新回合）先摘除，避免双摘要。
		const stale = tailByAnchor.get(round.anchor);
		if (stale) {
			removeTailHost(stale);
			mountedTails.delete(stale);
			tailByAnchor.delete(round.anchor);
		}
		const tail: MountedRoundTail = { host: undefined, container: undefined, parts: [], round };
		const host: any = {
			[COMPACT_ROUND_TAIL_KEY]: true,
			outputPad: Number(round.anchor?.outputPad) || 0,
			children: [],
			render: (width: number) => tail.parts.flatMap((part: any) => part?.render?.(width) ?? []),
			childAtRow(localRow: number, width: number) {
				let offset = 0;
				for (const part of tail.parts) {
					const lines = part?.render?.(width);
					const count = Array.isArray(lines) ? lines.length : 0;
					if (localRow < offset + count) {
						return part?.childAtRow?.(localRow - offset, width) ?? null;
					}
					offset += count;
				}
				return null;
			},
			invalidate: () => {
				for (const part of tail.parts) part?.invalidate?.();
			},
		};
		Object.defineProperty(host, "expanded", {
			configurable: true,
			get: () => tail.round?.anchor?.expanded === true,
			set: (value: boolean) => {
				const anchor = tail.round?.anchor;
				if (anchor) anchor.expanded = value;
			},
		});
		// 点击/悬停归属与 anchor 同一展开入口；toggle 每次 renderRound 重建，按值转发。
		// 经 tail.round 动态解引用：重建过户时 anchor 可能换成别的组件。
		ensureAssistantSetExpanded(host);
		Object.defineProperty(host, "roundAnchor", {
			configurable: true,
			get: () => tail.round?.anchor,
		});
		host[ASSISTANT_TOGGLE_ROUND_KEY] = (expanded: boolean) =>
			tail.round?.anchor?.[ASSISTANT_TOGGLE_ROUND_KEY]?.(expanded);
		tail.host = host;
		tailByAnchor.set(round.anchor, tail);
		mountedTails.add(tail);
		round.tail = tail;
		return tail;
	};

	/**
	 * 尾行归位。目标位：活回合（运行中/收尾静默期）且未展开 → 容器最末，
	 * 计数行钉在可写底缘，运行中到达的提示行/custom 条目只能落在
	 * 它上方，不会被顶离底部截成两行；其余（收尾回合、展开的回合）→ 本回合
	 * 第一个外露行之前（外层行切段：摘要只盖它之前那一段工具），没有外露行
	 * 则落在最后一个成员之后；外来行统一换到摘要行之下。展开的回合不按 live
	 * 推到底：展开卡属于回合原位，推进容器末尾会把它挪到别的消息之间。
	 * 尾行已在目标位就不动容器：展开/收起只换 tail.parts，无谓的重摘重插
	 * 本身就是摘要行挪位的来源。
	 */
	const syncTailPosition = (round: CompactRound): void => {
		const tail = round.tail;
		if (!tail?.host) return;
		const container =
			tail.container?.children?.includes?.(round.anchor) === true
				? tail.container
				: tailContainerOf(round.anchor);
		if (!container || !Array.isArray(container.children)) return;
		tail.container = container;
		const children = container.children as any[];
		const ids = roundToolCallIds(round);
		const live = roundLive(round);
		const isMember = roundMemberMatcher(round);
		// 收尾后，本回合的外露行（edit/write/ask）一律排到摘要行之下；
		// 回合还在跑时它们留在原位，摘要行才能钉在可写底缘。
		const staysAbove = (value: any): boolean =>
			isMember(value) && (!isOuterToolRow(ids, value) || live);
		const pinToEnd = live && round.anchor?.expanded !== true;
		/** 摘要行落在第一个外露行之前：外层行切出的那一段到此为止。 */
		const outerFirst = (list: any[]): number => {
			if (live) return -1;
			for (let i = 0; i < list.length; i++) if (isOuterToolRow(ids, list[i])) return i;
			return -1;
		};
		const current = children.indexOf(tail.host);
		// 摘尾行前先定目标位，已在位就整段跳过。
		let last = -1;
		for (let i = 0; i < children.length; i++) {
			if (children[i] === tail.host || !staysAbove(children[i])) continue;
			last = i;
		}
		const outer = outerFirst(children);
		// 外露行压在摘要行上方就前移；已经在下方就别再越过它，否则每帧来回搬。
		let desired = pinToEnd || last < 0 ? children.length - 1 : last + 1;
		if (!pinToEnd && outer >= 0 && outer < current) desired = outer;
		if (current === desired) return;
		if (current >= 0) children.splice(current, 1);
		let first = -1;
		last = -1;
		for (let i = 0; i < children.length; i++) {
			if (!staysAbove(children[i])) continue;
			if (first < 0) first = i;
			last = i;
		}
		const lastMember = last >= 0 ? children[last] : undefined;
		const intruders: any[] = [];
		for (let i = last - 1; i > first; i--) {
			// 用户消息永远留在原地：挪走会把别人的消息挪到用户消息下面去。
			// custom 通知同理：它是回合内的透明行，不被统计也不挪位。
			if (
				staysAbove(children[i]) ||
				isUserMessageComponent(children[i]) ||
				isTransparentComponent(children[i])
			) {
				continue;
			}
			intruders.unshift(children.splice(i, 1)[0]);
		}
		if (lastMember) last = children.indexOf(lastMember);
		const outerAfter = outerFirst(children);
		const insertAt = outerAfter >= 0 ? outerAfter : last < 0 ? children.length : last + 1;
		if (pinToEnd) {
			// 活回合：外来行压到最后成员之后，尾行占容器最末。
			children.splice(insertAt, 0, ...intruders);
			children.push(tail.host);
		} else {
			children.splice(insertAt, 0, tail.host, ...intruders);
		}
		tail.host[TOOL_GROUPING_PARENT_KEY] = container;
	};

	const unmountRoundTail = (round: CompactRound): void => {
		const tail = round.tail;
		if (!tail) return;
		round.tail = undefined;
		removeTailHost(tail);
		mountedTails.delete(tail);
		if (tailByAnchor.get(round.anchor) === tail) tailByAnchor.delete(round.anchor);
	};

	/**
	 * pi 把新工具卡 append 在容器末尾（尾行之后）：updateDisplay 时把所属回合的
	 * 尾行压回末尾。只有 live/收尾静默期的回合还会长工具。
	 */
	const syncTailForTool = (toolCallId: string): void => {
		if (!toolCallId) return;
		for (const round of allRounds()) {
			if (!roundToolCallIds(round).has(toolCallId)) continue;
			// 工具收尾后活干完了：挂起的收尾请求当场兑现，摘要行立刻翻成 Ran for。
			if (retryDeferredFinalize(round)) return;
			// 槽位是在消息更新时画的，当时工具组件还不存在：组件到了就补上。
			// 参数流式更新也走这里，槽位卡跟着换内容。
			if (round.pendingLiveTool || roundLive(round)) renderRound(round);
			else if (round.tail) syncTailPosition(round);
			return;
		}
	};

	/**
	 * refresh 重建时继承旧回合：resetRounds 只清索引不摘 compact 尾行，
	 * 残留尾行带着旧 round。同一组件重放同一消息（lastMessage 回放）
	 * 才算重建——保留挂钟起点、已脱离的工具历史与尾行组件本身；
	 * 旧回合已收尾的直接落成折叠态（不回摆 Running、不重演静默期），
	 * 仍活动的只接回挂钟，Running 时长继续走。
	 */
	const adoptPriorRound = (round: CompactRound, message: any): void => {
		let prior: CompactRound | undefined;
		for (const tail of mountedTails) {
			const stale = tail.round as CompactRound | undefined;
			if (
				stale &&
				// 先认组件：重放时消息对象未必是同一个（会话重读/重建），
				// 只认消息身份会漏掉本该接回的回合，摘要行就此掉队。
				(stale.anchor === round.anchor ||
					stale.messages.has(round.anchor) ||
					stale.detachedMessages.includes(message))
			) {
				prior = stale;
				break;
			}
		}
		if (!prior) return;
		round.startedAt = prior.startedAt;
		if (typeof prior.wallStartedAt === "number") round.wallStartedAt = prior.wallStartedAt;
		if (prior.detachedMessages.length) round.detachedMessages.push(...prior.detachedMessages);
		if (!prior.active) {
			round.active = false;
			round.endedAt = prior.endedAt ?? round.startedAt;
		}
		const tail = prior.tail;
		if (tail) {
			prior.tail = undefined;
			if (tailByAnchor.get(prior.anchor) === tail) tailByAnchor.delete(prior.anchor);
			tail.round = round;
			tailByAnchor.set(round.anchor, tail);
			round.tail = tail;
		}
	};

	/** 新建活回合：起点用消息真实时刻（回放里 Date.now 会把整轮挤在同一毫秒）。 */
	const createRound = (anchor: any, message: any): CompactRound => {
		const round: CompactRound = {
			anchor,
			messages: new Map(),
			detachedMessages: [],
			active: true,
			suppressedToolIds: new Set(),
			liveSlotToolIds: new Set(),
			startedAt: isUsableTimestamp(message?.timestamp) ? message.timestamp : Date.now(),
			wallStartedAt: Date.now(),
		};
		liveRounds.add(round);
		activateRound(round);
		adoptPriorRound(round, message);
		return round;
	};

	/**
	 * 尾行挂载入口：makeParts 按渲染态产出内容（折叠态 [摘要行]，live 态
	 * [摘要行, 槽位卡]），identity 决定行内 hover/点击归属组件（尾行模式下是
	 * host，hit-test 直达它）。anchor 未挂进任何容器时（独立渲染）退回
	 * contentContainer——与旧行为一致。
	 */
	const mountRoundTail = (round: CompactRound, makeParts: (identity: any) => any[]): void => {
		if (!tailContainerOf(round.anchor)) {
			// anchor 不在任何容器里（独立渲染/未挂载）：退回 anchor 内部，与旧行为一致。
			unmountRoundTail(round);
			for (const part of makeParts(round.anchor)) {
				round.anchor?.contentContainer?.addChild?.(part);
			}
			return;
		}
		const tail = ensureTailHost(round);
		tail.parts = makeParts(tail.host);
		tail.host.children = tail.parts;
		syncTailPosition(round);
	};

	const activateRound = (round: CompactRound): void => {
		flushSettle();
		round.active = true;
		if (!round.startedAt) round.startedAt = Date.now();
		delete round.endedAt;
		activeRound = round;
		deps.query?.setCompactSummaryActive?.(true);
		ensureRoundTick();
	};

	/** 结束回合活动态；render=true 时走静默期，延迟 FOLD_SETTLE_MS 再收拢。 */
	const finishRound = (round: CompactRound, endTimestamp?: number): void =>
		endRound(round, true, endTimestamp);

	/**
	 * 重放/重建结束后的对账：mountedTails 里凡 tail.round 不在本 pass 回合名单的
	 * 都是没被收编的孤儿（anchor 组件没了、消息换成了新对象、回放顺序错位），
	 * 就地摘除。收编过的尾行 round 已过户到新 round，不在此列。
	 */
	const sweepOrphanTails = (): void => {
		for (const tail of [...mountedTails]) {
			const round = tail.round as CompactRound | undefined;
			// 回合还在本 pass 名单里、且没有同 anchor 的更新 tail 顶位时保留。
			if (round && liveRounds.has(round)) {
				const anchor = round.anchor;
				if (!anchor || tailByAnchor.get(anchor) === tail) continue;
			}
			removeTailHost(tail);
			mountedTails.delete(tail);
			if (round?.anchor && tailByAnchor.get(round.anchor) === tail) {
				tailByAnchor.delete(round.anchor);
			}
			if (round?.tail === tail) round.tail = undefined;
		}
	};

	const resetRounds = (): void => {
		for (const round of [...pendingFoldRounds]) clearFoldTimer(round);
		activeRound = undefined;
		liveRounds.clear();
		roundByComponent = new WeakMap();
		expandedRoundToolIds.clear();
		explicitRoundToolIds.clear();
		liveSlotToolIds.clear();
		// 尾行是 transcript 兄弟组件：compact 下保留为静态行（与原 anchor 内摘要
		// 一致；同 anchor 重建回合时 ensureTailHost 去重摘除），非 compact 摘掉，
		// 别把紧凑摘要带进 default 渲染。
		for (const tail of [...mountedTails]) {
			const container = tailHostContainer(tail);
			if (!container) {
				mountedTails.delete(tail);
				continue;
			}
			tail.container = container;
			if (config.mode === "compact") continue;
			container.removeChild(tail.host);
			mountedTails.delete(tail);
			if (tail.round?.tail === tail) tail.round.tail = undefined;
			if (tail.round?.anchor && tailByAnchor.get(tail.round.anchor) === tail) {
				tailByAnchor.delete(tail.round.anchor);
			}
		}
		deps.query?.setCompactSummaryActive?.(false);
		stopRoundTick();
	};

	/**
	 * 兜底：resetRounds 会丢掉回合索引但保留已挂的尾行，重放没能接回的回合会一直
	 * active——尾行永远显示 Running...（时长还在涨）却不再计入新工具。既不是活动
	 * 回合也不在收尾静默期的活回合就地收尾，不让它永远挂在屏幕上。
	 */
	const settleStrandedRounds = (): void => {
		for (const tail of [...mountedTails]) {
			const round = tail.round as CompactRound | undefined;
			if (!round?.active || round === activeRound || pendingFoldRounds.has(round)) continue;
			endRound(round, true);
		}
	};

	/**
	 * 会话已空闲时收尾末尾回合。重建 pass 内仍按顺序并回合（同一 turn 的多条
	 * 消息要合成一条摘要），只在 pass 结束时对账：会话没在跑，末尾那条就不会
	 * 再长出内容，停在 Running 是假的。
	 */
	const settleTrailingRound = (): void => {
		if (!sessionIdle()) return;
		const round = activeRound;
		if (!round) return;
		finalizeRound(round);
		renderRound(round);
	};

	return {
		get activeRound() {
			return activeRound;
		},
		get roundByComponent() {
			return roundByComponent;
		},
		get expandedRoundToolIds() {
			return expandedRoundToolIds;
		},
		get explicitRoundToolIds() {
			return explicitRoundToolIds;
		},
		get liveSlotToolIds() {
			return liveSlotToolIds;
		},
		get pendingFoldRounds() {
			return pendingFoldRounds;
		},
		requestRender,
		roundLive,
		roundWallMs,
		summarize,
		stopRoundTick,
		ensureRoundTick,
		allRounds,
		sessionIdle,
		clearFoldTimer,
		finalizeRound,
		endRound,
		retryDeferredFinalize,
		sealRound,
		flushSettle,
		renderAssistantWithoutThinking,
		collapseTool,
		collapseTools,
		markRoundToolUserExpanded,
		roundHasLiveWork,
		tailContainerOf,
		containerOfHost,
		crossesUserMessage,
		joinableActiveRound,
		joinOrCreateRound,
		tailHostContainer,
		removeTailHost,
		ensureTailHost,
		syncTailPosition,
		unmountRoundTail,
		syncTailForTool,
		adoptPriorRound,
		createRound,
		mountRoundTail,
		activateRound,
		finishRound,
		sweepOrphanTails,
		resetRounds,
		settleStrandedRounds,
		settleTrailingRound,
		setUiRef(ui: any) {
			uiRef = ui;
		},
		setIdleRef(idle: (() => boolean) | undefined) {
			idleRef = idle;
		},
		nextSettleGeneration() {
			return ++settleGeneration;
		},
		isSettleGeneration(g: number) {
			return g === settleGeneration;
		},
	};
}

export type CompactRoundEngine = ReturnType<typeof createCompactRoundEngine>;
