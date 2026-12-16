/**
 * 流式渲染节流。
 *
 * Pi 的交互层在每个 `message_update` 都调用
 * `AssistantMessageComponent.updateContent()`。1.4 会 `clear()` 内容容器并
 * `new Markdown(...)`，Markdown 的实例级缓存永远不命中；1.5 改为复用 markdown
 * slot，但每个 token 仍会 `setText()` 重跑整段 lex/wrap/measure（上游 issue
 * #6665 只修了实例复用）。扩展侧最安全的兜底仍是把中间帧合并到 ~10fps：
 *
 * - `isStreaming !== true` 一律直通（`message_end` 会无条件做最终渲染）；
 * - 流式中间帧按 `config.streamThrottleMs` 合并，尾帧用 timer 补一次，
 *   避免模型停顿或流结束时停在旧内容；
 * - 两档节奏：正常按 `streamThrottleMs` 合并；积压超过 30 帧时进入 catch-up，
 *   改用 40ms 间隔追赶，积压回落后退出（Codex Smooth/CatchUp 的简化版）。
 *   catch-up 不逐帧直通，始终只画最新内容；
 * - 只合并 `updateContent`，工具调用识别在 Pi 的 `message_update` 分支里，
 *   不经过这里，因此不会漏工具。
 *
 * `streamThrottleMs = 0` 可完全关闭。1.5 下的热路径基准仍显示：40 帧长回复
 * 不节流 ~244ms，默认 100ms 节流 ~48ms。
 */

import { getAssistantMessagePrototype } from "../compat/pi-internals.ts";
import { config } from "../config/config.ts";
import {
	PATCH_NAME_KEY,
	PROTOTYPE_ORIGINAL_KEY,
	patchRegistry,
	STREAM_THROTTLE_PATCH,
} from "../utils/patch-keys.ts";

type UpdateContent = (message: any, isStreaming?: boolean) => void;

type ThrottleState = {
	/** 上一次真正渲染的时间（合成时钟下由测试推进）。 */
	last: number;
	initialized: boolean;
	timer: ReturnType<typeof setTimeout> | null;
	pending: any;
	/** 自上次渲染以来被合并掉的帧数，用于两档节流。 */
	dropped: number;
	/** 当前节奏：smooth 按配置间隔，catchUp 用更短间隔追赶。 */
	mode: "smooth" | "catchUp";
	/** 进入 catch-up 的时间，用于最短保持窗口。 */
	modeSince: number;
};

/** 积压超过这个帧数就进入 catch-up（Codex Smooth/CatchUp 的简化版）。 */
const CATCH_UP_PENDING_FRAMES = 30;
/** 积压降到这个帧数以下才退出 catch-up，避免在阈值附近来回切换。 */
const CATCH_UP_EXIT_FRAMES = 10;
/** catch-up 间隔：比正常窗口短，但仍限制刷新频率，不逐帧直通。 */
const CATCH_UP_INTERVAL_MS = 40;
/** catch-up 最短保持时间：刚进入就退出会立刻再次触发。 */
const CATCH_UP_HOLD_MS = 250;

const states = new WeakMap<object, ThrottleState>();
let now: () => number = () => performance.now();
/** node:test 默认关闭，避免改动既有流式用例的时序；单测/基准显式开启。 */
let forceEnabledForTests = false;

/** 仅供测试/基准：替换时钟（传 null 恢复 performance.now）。 */
export function _setStreamThrottleClock(fn: (() => number) | null): void {
	now = fn ?? (() => performance.now());
}

/** 仅供测试/基准：测试环境默认关闭，显式开启后再安装补丁。 */
export function _setStreamThrottleEnabledForTests(value: boolean): void {
	forceEnabledForTests = value;
}

function throttleMs(): number {
	if (!forceEnabledForTests && process.env.NODE_TEST_CONTEXT !== undefined) return 0;
	const value = config.streamThrottleMs;
	return Number.isFinite(value) && value > 0 ? value : 0;
}

function stateOf(component: object): ThrottleState {
	let state = states.get(component);
	if (!state) {
		state = {
			last: 0,
			initialized: false,
			timer: null,
			pending: undefined,
			dropped: 0,
			mode: "smooth",
			modeSince: 0,
		};
		states.set(component, state);
	}
	return state;
}

function cancelPending(state: ThrottleState): void {
	if (state.timer) clearTimeout(state.timer);
	state.timer = null;
	state.pending = undefined;
}

export type StreamThrottleHooks = { dispose(): void };

/**
 * 安装节流包装。必须晚于 compact-mode / compact-thinking / 打点段落，
 * 保证包装在最外层；重复安装会先拆掉旧包装，避免套娃。
 */
export function installStreamThrottle(): StreamThrottleHooks {
	const prototype = getAssistantMessagePrototype();
	if (!prototype) return { dispose() {} };

	const previous = patchRegistry.get<StreamThrottleHooks & { active: boolean }>(
		STREAM_THROTTLE_PATCH,
	);
	if (previous) previous.dispose();

	const downstream = prototype.updateContent as UpdateContent;
	if (typeof downstream !== "function") {
		return { dispose() {} };
	}

	const patch: StreamThrottleHooks & { active: boolean } = {
		active: true,
		dispose() {
			patch.active = false;
			if (prototype.updateContent === installed) prototype.updateContent = downstream;
			patchRegistry.dispose(STREAM_THROTTLE_PATCH, patch);
		},
	};

	const installed = function (this: any, message: any, isStreaming?: boolean): void {
		if (!patch.active) {
			downstream.call(this, message, isStreaming);
			return;
		}

		// 非流式（最终帧、hover/展开、主题切换）必须立即渲染。
		if (isStreaming !== true) {
			const state = states.get(this);
			if (state) {
				cancelPending(state);
				state.dropped = 0;
				state.mode = "smooth";
				state.modeSince = 0;
			}
			downstream.call(this, message, isStreaming);
			return;
		}

		const interval = throttleMs();
		if (interval <= 0) {
			downstream.call(this, message, true);
			return;
		}

		const state = stateOf(this);
		const at = now();
		// 退出 catch-up：至少保持一个窗口，且积压已明显下降，避免阈值附近抖动。
		if (
			state.mode === "catchUp" &&
			at - state.modeSince >= CATCH_UP_HOLD_MS &&
			state.dropped < CATCH_UP_EXIT_FRAMES
		) {
			state.mode = "smooth";
		}
		// catch-up 只是更短的间隔，仍然只画最新内容，不逐帧回放积压。
		const effective =
			state.mode === "catchUp" ? Math.min(interval, CATCH_UP_INTERVAL_MS) : interval;
		const due = !state.initialized || at - state.last >= effective;
		if (due) {
			cancelPending(state);
			state.initialized = true;
			state.last = at;
			state.dropped = 0;
			downstream.call(this, message, true);
			return;
		}

		// 积压够多：切到 catch-up 并立刻补一帧（只补最新内容）。
		if (state.initialized && state.dropped + 1 >= CATCH_UP_PENDING_FRAMES) {
			cancelPending(state);
			state.mode = "catchUp";
			state.modeSince = at;
			state.last = at;
			state.dropped = 0;
			downstream.call(this, message, true);
			return;
		}

		// 中间帧：只保留最新内容，到点补一帧。
		state.dropped += 1;
		state.pending = message;
		if (state.timer) return;
		const delay = Math.max(0, effective - (at - state.last));
		state.timer = setTimeout(() => {
			state.timer = null;
			const pending = state.pending;
			state.pending = undefined;
			if (!patch.active || pending === undefined) return;
			state.last = now();
			state.dropped = 0;
			downstream.call(this, pending, true);
		}, delay);
		state.timer.unref?.();
	};

	prototype.updateContent = installed;
	// 与打点段落一致：后装的 compact-thinking 经此键直达原生，避免 shutdown
	// 恢复时停在节流包装器上（它已不再属于当前链）。
	(installed as any)[PROTOTYPE_ORIGINAL_KEY] =
		(downstream as any)?.[PROTOTYPE_ORIGINAL_KEY] ?? downstream;
	(installed as any)[PATCH_NAME_KEY] = "stream-throttle";
	patchRegistry.install(STREAM_THROTTLE_PATCH, patch);
	return patch;
}
