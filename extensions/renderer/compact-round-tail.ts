import { ASSISTANT_TOGGLE_ROUND_KEY, TOOL_GROUPING_PARENT_KEY } from "../utils/patch-keys.ts";
import type { ContainerLookup } from "./compact-container.ts";
import type { CompactRound } from "./compact-round-engine.ts";
import type { MountedRoundTail } from "./compact-state.ts";
import {
	COMPACT_ROUND_TAIL_KEY,
	ensureAssistantSetExpanded,
	isTransparentComponent,
	isUserMessageComponent,
	mountedTails,
	tailByAnchor,
} from "./compact-state.ts";

export type CompactRoundTailDeps = {
	renderRound: (round: CompactRound) => void;
	roundLive: (round: CompactRound) => boolean;
	roundToolCallIds: (round: CompactRound) => Set<string>;
	roundMemberMatcher: (round: CompactRound) => (value: any) => boolean;
	isOuterToolRow: (ids: Set<string>, value: any) => boolean;
	isDeferredContainer: (value: any) => boolean;
	safeChildrenOf: (container: any) => any[] | undefined;
	tailContainerStateOf: (anchor: any) => ContainerLookup;
	removeTailHost: (tail: MountedRoundTail) => boolean;
	scheduleDeferredRound: (round: CompactRound) => void;
	allRounds: () => CompactRound[];
	retryDeferredFinalize: (round: CompactRound) => boolean;
};

export function createCompactRoundTail(deps: CompactRoundTailDeps) {
	const {
		renderRound,
		roundLive,
		roundToolCallIds,
		roundMemberMatcher,
		isOuterToolRow,
		isDeferredContainer,
		safeChildrenOf,
		tailContainerStateOf,
		removeTailHost,
		scheduleDeferredRound,
		allRounds,
		retryDeferredFinalize,
	} = deps;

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
		let container: any;
		const cached = tail.container;
		if (cached && typeof cached === "object") {
			if (isDeferredContainer(cached)) {
				scheduleDeferredRound(round);
				return;
			}
			if (safeChildrenOf(cached)?.includes(round.anchor)) container = cached;
		}
		if (!container) {
			const state = tailContainerStateOf(round.anchor);
			if (state.status === "deferred") {
				scheduleDeferredRound(round);
				return;
			}
			if (state.status !== "found") return;
			container = state.container;
		}
		const children = safeChildrenOf(container);
		if (!children) {
			scheduleDeferredRound(round);
			return;
		}
		tail.container = container;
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
		if (!removeTailHost(tail)) {
			scheduleDeferredRound(round);
			return;
		}
		round.tail = undefined;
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

	/**
	 * 尾行挂载入口：makeParts 按渲染态产出内容（折叠态 [摘要行]，live 态
	 * [摘要行, 槽位卡]），identity 决定行内 hover/点击归属组件（尾行模式下是
	 * host，hit-test 直达它）。anchor 未挂进任何容器时（独立渲染）退回
	 * contentContainer——与旧行为一致。
	 */
	const mountRoundTail = (round: CompactRound, makeParts: (identity: any) => any[]): void => {
		const state = tailContainerStateOf(round.anchor);
		if (state.status === "deferred") {
			scheduleDeferredRound(round);
			return;
		}
		if (state.status === "missing") {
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

	return {
		ensureTailHost,
		syncTailPosition,
		unmountRoundTail,
		syncTailForTool,
		adoptPriorRound,
		mountRoundTail,
	};
}

export type CompactRoundTail = ReturnType<typeof createCompactRoundTail>;
