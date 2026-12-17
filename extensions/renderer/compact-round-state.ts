/** 供采纳为回合边界的 timestamp：必须是看起来像 epoch 毫秒的数（桩数据/秒级会被拒）。 */
export function isUsableTimestamp(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isFinite(value) &&
		value >= 1_600_000_000_000 &&
		value <= Date.now() + 60_000
	);
}

/**
 * 末块仍是 thinking = 思考还在长；后面跟了正文或工具调用就算结束。
 */
export function hasTrailingThinking(message: any): boolean {
	const content = Array.isArray(message?.content) ? message.content : [];
	for (let i = content.length - 1; i >= 0; i--) {
		const item = content[i];
		if (item?.type === "thinking") return true;
		if (item?.type === "toolCall") return false;
		if (item?.type === "text" && String(item.text ?? "").trim()) return false;
	}
	return false;
}

/** 运行中的工具：已开始且尚无最终结果。 */
export function isRunningTool(tool: any): boolean {
	return tool?.executionStarted === true && (!tool.result || tool.isPartial === true);
}

export type RoundLike = {
	anchor: any;
	messages: Map<any, any>;
	detachedMessages: any[];
	active: boolean;
	suppressedToolIds: Set<string>;
	liveSlotToolIds: Set<string>;
	settleUntil?: number;
	endRequest?: { endTimestamp?: number };
	outerSealed?: boolean;
	pendingLiveTool?: boolean;
	foldTimer?: ReturnType<typeof setTimeout>;
	startedAt: number;
	wallStartedAt: number;
	endedAt?: number;
	tail?: any;
};

export function roundMessages(round: RoundLike): any[] {
	return [...round.messages.values(), ...round.detachedMessages];
}

export function roundToolCallIds(round: RoundLike): Set<string> {
	const ids = new Set<string>();
	for (const message of roundMessages(round)) {
		for (const item of Array.isArray(message?.content) ? message.content : []) {
			if (item?.type === "toolCall" && typeof item.id === "string") ids.add(item.id);
		}
	}
	return ids;
}

export function roundHasSummaryContent(round: RoundLike, outerTools: Set<string>): boolean {
	for (const message of roundMessages(round)) {
		for (const item of Array.isArray(message?.content) ? message.content : []) {
			if (item?.type === "thinking" && String(item.thinking ?? "").trim()) return true;
			if (
				item?.type === "toolCall" &&
				typeof item.name === "string" &&
				!outerTools.has(item.name)
			) {
				return true;
			}
		}
	}
	return false;
}

export function isOuterToolRow(ids: Set<string>, value: any, outerTools: Set<string>): boolean {
	return (
		typeof value?.toolCallId === "string" &&
		ids.has(value.toolCallId) &&
		outerTools.has(String(value.toolName ?? ""))
	);
}

export function roundMemberMatcher(round: RoundLike): (value: any) => boolean {
	const ids = roundToolCallIds(round);
	const matchesTool = (value: any): boolean =>
		typeof value?.toolCallId === "string" && ids.has(value.toolCallId);
	return (value: any): boolean =>
		round.messages.has(value) ||
		matchesTool(value) ||
		(Array.isArray(value?.children) && value.children.some(matchesTool));
}
