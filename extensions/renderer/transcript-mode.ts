/**
 * 会话记录浏览层：对齐 Claude Code 的 transcript 视图。
 *
 * on / compact 模式、全屏、输入框有焦点时按「展开工具输出」键（默认 ctrl+o），
 * 打开一个铺满屏幕的弹层，盖住对话区、输入框和底栏。弹层持有焦点，按键只用来翻阅。
 *
 * 弹层不走对话区的渲染流程：照着对话区现有组件新建一份副本来画。
 * - 工具卡：按原参数与结果新建 ToolExecutionComponent，全部展开；
 * - 模型回复：按原消息新建 AssistantMessageComponent，思考块完整显示；
 * - 其余（用户消息、提示、摘要）：不受展开影响，直接画原组件；
 * - compact 挂进对话区的回合尾行：跳过。
 * 副本带浏览标记（见 transcript-scope），compact 折叠、分组、互斥收起与行数上限都不作用于它们。
 * 对话区本身一个状态都不改，关掉弹层即恢复原样。
 *
 * Pi 把 app.tools.expand 列为保留键，registerShortcut 注册不上；这里在原始输入到达
 * 输入框之前拦截。只认 Pi 自己会响应该键的组件（带 actionHandlers 的编辑器），
 * 且对话区里有可展开的 `!` / `!!` 命令输出时把键还给 Pi——它用同一个键展开命令行输出。
 */

import {
	AssistantMessageComponent,
	BashExecutionComponent,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import { walkComponentTree } from "../utils/component-tree.ts";
import { keybindings, setInjectedKeybindings } from "../utils/keybindings.ts";
import { isCompactRoundTail } from "./compact-mode.ts";
import { stripToolFrameMarkers } from "./mouse/packets.ts";
import { fullscreenLazyTui, getToolMouseTui } from "./mouse/scroll.ts";
import { ToolGroupComponent } from "./tool/grouping.ts";
import { expandShortcutText } from "./tool/names.ts";
import { markTranscriptComponent, withTranscriptScope } from "./transcript-scope.ts";

const EXPAND_ACTION = "app.tools.expand";
// pi 的 BashExecutionComponent 在输出超过预览行数且已结束时，才在尾行给出
// 「ctrl+o to expand」；同样的键这时归 Pi，插件不接管。
const BASH_PREVIEW_LINES = 20;
// 与 Pi 的 tui.altScreen.pageUp/pageDown 同一重叠行数，翻页后保留上下文。
const PAGE_SCROLL_OVERLAP = 4;
const WHEEL_LINES = 3;
/** 滚动停手多久之后才允许刷新内容：滚动帧沿用缓存，长会话不每帧重排。 */
const SCROLL_QUIET_MS = 300;
/** 无签名变化时的兜底刷新间隔：覆盖不受签名跟踪的组件。 */
const STALE_REBUILD_MS = 500;

let now = () => performance.now();
/** 仅供测试/基准：替换时钟（传 null 恢复 performance.now）。 */
export function _setTranscriptClock(fn: (() => number) | null): void {
	now = fn ?? (() => performance.now());
}

type TranscriptUi = {
	onTerminalInput(handler: (data: string) => { consume?: boolean } | undefined): () => void;
	custom<T>(factory: (...args: any[]) => any, options?: any): Promise<T>;
};

type ScrollAction =
	| { kind: "lines"; lines: number }
	| { kind: "half"; direction: 1 | -1 }
	| { kind: "page"; direction: 1 | -1 }
	| { kind: "top" }
	| { kind: "bottom" }
	| { kind: "prompt"; direction: 1 | -1 };

const SCROLL_KEYS: Array<[string[], ScrollAction]> = [
	[["j", "down", "ctrl+n"], { kind: "lines", lines: 1 }],
	[["k", "up", "ctrl+p"], { kind: "lines", lines: -1 }],
	[["ctrl+d"], { kind: "half", direction: 1 }],
	[["ctrl+u"], { kind: "half", direction: -1 }],
	[["space", "ctrl+f", "pageDown"], { kind: "page", direction: 1 }],
	[["b", "ctrl+b", "shift+space", "pageUp"], { kind: "page", direction: -1 }],
	[["g", "home"], { kind: "top" }],
	[["shift+g", "end"], { kind: "bottom" }],
	[["}"], { kind: "prompt", direction: 1 }],
	[["{"], { kind: "prompt", direction: -1 }],
];

const EXIT_KEYS = ["escape", "q", "ctrl+c"];

function matchesAny(data: string, keys: string[]): boolean {
	return keys.some((key) => matchesKey(data, key as any));
}

export function transcriptScrollAction(data: string): ScrollAction | undefined {
	for (const [keys, action] of SCROLL_KEYS) {
		if (matchesAny(data, keys)) return action;
	}
	return undefined;
}

export function isTranscriptExitKey(data: string): boolean {
	return matchesAny(data, EXIT_KEYS) || keybindings().matches(data, EXPAND_ACTION);
}

// ---------------------------------------------------------------------------
// 副本
// ---------------------------------------------------------------------------

type TranscriptItem = { view: any; prompt: boolean };
type CloneEntry = { view: any; signature: unknown[] };

const clones = new WeakMap<object, CloneEntry>();

function sameSignature(left: unknown[], right: unknown[]): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

function reuseOrClone(live: any, signature: unknown[], build: () => any): any {
	const cached = clones.get(live);
	if (cached && sameSignature(cached.signature, signature)) return cached.view;
	const view = withTranscriptScope(build);
	markTranscriptComponent(view);
	clones.set(live, { view, signature });
	return view;
}

function cloneTool(live: any): any {
	const signature = [
		live.args,
		live.result,
		live.isPartial,
		live.executionStarted,
		live.argsComplete,
	];
	return reuseOrClone(live, signature, () => {
		const view: any = new ToolExecutionComponent(
			live.toolName,
			live.toolCallId,
			live.args,
			{
				showImages: live.showImages,
				imageWidthCells: live.imageWidthCells,
				outputPad: live.outputPad,
			},
			live.toolDefinition,
			live.ui,
			live.cwd,
		);
		if (live.argsComplete) view.setArgsComplete();
		if (live.executionStarted) view.markExecutionStarted();
		if (live.result) view.updateResult(live.result, live.isPartial === true);
		view.setExpanded(true);
		return view;
	});
}

function cloneAssistant(live: any): any {
	const message = live.lastMessage;
	if (!message) return undefined;
	return reuseOrClone(live, [message, live.isStreaming], () => {
		const view: any = new AssistantMessageComponent(
			undefined,
			false,
			live.markdownTheme,
			live.hiddenThinkingLabel,
			live.outputPad,
			live.markdownTransformers,
		);
		view.updateContent(message, live.isStreaming === true);
		return view;
	});
}

/** 对话区（Pi 的 chatContainer）：直接装着回复或用户消息的那个容器。 */
export function findChatContainer(root: any): any {
	let found: any;
	walkComponentTree(root, (value: any) => {
		if (found) return false;
		const children = value?.children;
		if (
			Array.isArray(children) &&
			children.some(
				(child: any) =>
					child instanceof AssistantMessageComponent || child instanceof UserMessageComponent,
			)
		) {
			found = value;
			return false;
		}
		return undefined;
	});
	return found;
}

/** 按对话区现有内容生成浏览项：工具与回复用副本，其余直接用原组件。 */
export function collectTranscriptItems(container: any): TranscriptItem[] {
	const items: TranscriptItem[] = [];
	const pushTool = (tool: any) => {
		if (tool instanceof ToolExecutionComponent)
			items.push({ view: cloneTool(tool), prompt: false });
	};
	for (const child of Array.isArray(container?.children) ? container.children : []) {
		if (isCompactRoundTail(child)) continue;
		if (child instanceof ToolGroupComponent) {
			for (const tool of child.children) pushTool(tool);
		} else if (child instanceof ToolExecutionComponent) {
			pushTool(child);
		} else if (child instanceof AssistantMessageComponent) {
			const view = cloneAssistant(child);
			if (view) items.push({ view, prompt: false });
		} else if (child && typeof child.render === "function") {
			items.push({ view: child, prompt: child instanceof UserMessageComponent });
		}
	}
	return items;
}

const componentIds = new WeakMap<object, number>();
let nextComponentId = 1;

function componentIdentity(value: any): number {
	if (!value || typeof value !== "object") return 0;
	let id = componentIds.get(value);
	if (id === undefined) {
		id = nextComponentId++;
		componentIds.set(value, id);
	}
	return id;
}

/** 工具结果文本长度：签名用，避免为此跑一次 render。 */
function toolResultLength(tool: any): number {
	try {
		const content = tool?.toolResult?.content;
		if (!Array.isArray(content)) return 0;
		let total = 0;
		for (const block of content) {
			total += typeof block?.text === "string" ? block.text.length : 1;
		}
		return total;
	} catch {
		return 0;
	}
}

function messageTextLength(message: any): number {
	const content = Array.isArray(message?.content) ? message.content : [];
	let total = 0;
	for (const block of content) {
		total += typeof block?.text === "string" ? block.text.length : 1;
	}
	return total;
}

/**
 * 对话区内容签名：只读组件字段，不触发 render。
 * 变了才重新收集浏览项并整屏重排；纯滚动因此只做视口切分。
 */
export function transcriptSignature(container: any): string {
	if (!container) return "";
	const children: any[] = Array.isArray(container.children) ? container.children : [];
	const parts: string[] = [String(children.length)];
	for (const child of children) {
		const id = componentIdentity(child);
		if (child instanceof AssistantMessageComponent) {
			const streaming = (child as any).isStreaming ? 1 : 0;
			parts.push(`a${id}:${streaming}:${messageTextLength((child as any).lastMessage)}`);
		} else if (child instanceof ToolExecutionComponent) {
			const tool = child as any;
			parts.push(`t${id}:${tool.expanded ? 1 : 0}:${toolResultLength(tool)}`);
		} else if (child instanceof ToolGroupComponent) {
			const inner: any[] = Array.isArray((child as any).children) ? (child as any).children : [];
			const detail = inner
				.map((tool: any) => `${tool?.expanded ? 1 : 0}:${toolResultLength(tool)}`)
				.join(",");
			parts.push(`g${id}:${inner.length}:${detail}`);
		} else {
			parts.push(`o${id}`);
		}
	}
	return parts.join("|");
}

// ---------------------------------------------------------------------------
// 弹层
// ---------------------------------------------------------------------------

export type TranscriptViewOptions = {
	rows: () => number;
	items: () => TranscriptItem[];
	/**
	 * 对话区内容签名：只读组件字段、不触发 render。
	 * 提供时签名不变且不在滚动中就复用上一帧的整屏结果；缺省保持每帧重算。
	 */
	signature?: () => string;
	theme: any;
	close: () => void;
	focused: (view: object) => boolean;
	/** 正文滚动了 delta 行（正数为向下翻），bodyHeight 为正文可见行数。 */
	scrolled?: (delta: number, bodyHeight: number) => void;
};

type ScreenPoint = { row: number; col: number; scrollView?: unknown };

/** 整屏渲染结果：签名与宽度都没变时直接复用，纯滚动只做视口切分。 */
type RenderCache = {
	width: number;
	signature: string | undefined;
	lines: string[];
	promptRows: number[];
	builtAt: number;
};

/**
 * 让 Pi 的屏幕选区跟着浏览层的正文走。
 *
 * 有弹层时 Pi 的选区记的是屏幕行号（不挂 scrollView），复制也只从屏幕文字里取。
 * 正文滚动 delta 行后把选区上移 delta 行，高亮与复制都跟着原来的文字。
 * 选区有一端滚出正文区：屏幕上已没有那段文字，清掉选区，免得复制到别的内容。
 */
export function followScreenSelection(tui: any, delta: number, bodyHeight: number): void {
	if (!tui || delta === 0) return;
	const anchor: ScreenPoint | undefined = tui.selectionAnchor;
	const focus: ScreenPoint | undefined = tui.selectionFocus;
	if (!anchor || !focus || anchor.scrollView || focus.scrollView) return;
	const move = (point: ScreenPoint): ScreenPoint => ({ ...point, row: point.row - delta });
	const nextAnchor = move(anchor);
	const nextFocus = move(focus);
	const inside = (point: ScreenPoint) => point.row >= 0 && point.row < bodyHeight;
	if (!inside(nextAnchor) || !inside(nextFocus)) {
		tui.resetTextSelection?.();
		return;
	}
	tui.selectionAnchor = nextAnchor;
	tui.selectionFocus = nextFocus;
	const range = tui.selectionInitialRange;
	if (range?.start && range?.end) {
		tui.selectionInitialRange = { start: move(range.start), end: move(range.end) };
	}
	// 双击/三击按坐标累计：位置已变，不再和上一次点击连成多击。
	tui.lastClick = undefined;
}

export class TranscriptView {
	private scrollTop = 0;
	private followEnd = true;
	private bodyHeight = 1;
	private totalLines = 0;
	private promptRows: number[] = [];
	private hadFocus = false;
	private closed = false;
	/** 上一帧画出的滚动位置：与本帧不同就通知选区跟随。 */
	private renderedScrollTop: number | undefined;
	/** 整屏渲染缓存；null 表示下一帧必须重建。 */
	private cache: RenderCache | null = null;
	/** 最后一次用户滚动的时间：静默期内不重建，保证滚动帧成本只随视口增长。 */
	private lastScrollAt = Number.NEGATIVE_INFINITY;

	private readonly options: TranscriptViewOptions;

	constructor(options: TranscriptViewOptions) {
		this.options = options;
	}

	private maxScroll(): number {
		return Math.max(0, this.totalLines - this.bodyHeight);
	}

	private scrollTo(row: number): void {
		this.lastScrollAt = now();
		this.scrollTop = Math.max(0, Math.min(this.maxScroll(), row));
		this.followEnd = this.scrollTop >= this.maxScroll();
	}

	private scrollBy(lines: number): void {
		this.scrollTo(this.scrollTop + lines);
	}

	private apply(action: ScrollAction): void {
		switch (action.kind) {
			case "lines":
				this.scrollBy(action.lines);
				break;
			case "half":
				this.scrollBy(action.direction * Math.max(1, Math.floor(this.bodyHeight / 2)));
				break;
			case "page":
				this.scrollBy(action.direction * Math.max(1, this.bodyHeight - PAGE_SCROLL_OVERLAP));
				break;
			case "top":
				this.scrollTo(0);
				break;
			case "bottom":
				this.scrollTo(this.maxScroll());
				break;
			case "prompt": {
				const target =
					action.direction > 0
						? this.promptRows.find((row) => row > this.scrollTop)
						: this.promptRows.findLast((row) => row < this.scrollTop);
				if (target !== undefined) this.scrollTo(target);
				break;
			}
		}
	}

	private close(): void {
		if (this.closed) return;
		this.closed = true;
		this.options.close();
	}

	handleInput(data: string): void {
		if (isKeyRelease(data)) return;
		if (isTranscriptExitKey(data)) {
			this.close();
			return;
		}
		const action = transcriptScrollAction(data);
		if (action) this.apply(action);
		// 其余按键不做任何事：浏览层不编辑输入框。
	}

	/**
	 * 只接管滚轮。按下、拖动、松开不处理：Pi 有弹层时按屏幕文字做选中复制，
	 * 放行后浏览层里的文字照常能拖选、双击选词、复制。
	 */
	handleMouse(event: any): { handled: boolean } | undefined {
		if (event?.type !== "wheel") return undefined;
		const delta = Number(event.wheelDelta) || 0;
		if (delta !== 0) this.scrollBy(Math.sign(delta) * WHEEL_LINES);
		return { handled: true };
	}

	/** 重建整屏：收集浏览项、逐项 render、记下签名与构建时间。 */
	private rebuild(width: number, signature: string | undefined): void {
		const lines: string[] = [];
		const promptRows: number[] = [];
		withTranscriptScope(() => {
			for (const item of this.options.items()) {
				if (item.prompt) promptRows.push(lines.length);
				for (const line of item.view.render(width)) lines.push(stripToolFrameMarkers(line));
			}
		});
		this.cache = { width, signature, lines, promptRows, builtAt: now() };
	}

	render(width: number): string[] {
		// 其他界面抢走焦点（提问、权限确认等对话框）：让位给它。
		if (this.options.focused(this)) this.hadFocus = true;
		else if (this.hadFocus) queueMicrotask(() => this.close());

		// 底部两行：空一行隔开正文，下面是提示。
		const rows = Math.max(3, this.options.rows());
		this.bodyHeight = rows - 2;

		const signature = this.options.signature?.();
		const at = now();
		const scrolling = at - this.lastScrollAt < SCROLL_QUIET_MS;
		const cached = this.cache;
		// 没提供签名的调用方保持旧行为：每帧重算。
		const tracked = typeof this.options.signature === "function";
		const mustRebuild =
			cached === null ||
			cached.width !== width ||
			// 没有签名的调用方（旧用法）保持每帧重排，滚动中也一样。
			!tracked ||
			(!scrolling && (cached.signature !== signature || at - cached.builtAt >= STALE_REBUILD_MS));
		if (mustRebuild) this.rebuild(width, signature);
		const built = this.cache as RenderCache;

		this.totalLines = built.lines.length;
		this.promptRows = built.promptRows;
		if (this.followEnd) this.scrollTop = this.maxScroll();
		else this.scrollTop = Math.min(this.scrollTop, this.maxScroll());
		// 按键、滚轮、跟随新内容都会改滚动位置，统一在画出时结算一次。
		if (this.renderedScrollTop !== undefined && this.renderedScrollTop !== this.scrollTop) {
			this.options.scrolled?.(this.scrollTop - this.renderedScrollTop, this.bodyHeight);
		}
		this.renderedScrollTop = this.scrollTop;

		const body = built.lines.slice(this.scrollTop, this.scrollTop + this.bodyHeight);
		while (body.length < this.bodyHeight) body.push("");
		return [...body, "", this.hintLine(width)];
	}

	private hintLine(width: number): string {
		const theme = this.options.theme;
		const dim = (text: string) => (typeof theme?.fg === "function" ? theme.fg("dim", text) : text);
		const position =
			this.totalLines > this.bodyHeight
				? ` (${Math.min(100, Math.round(((this.scrollTop + this.bodyHeight) / this.totalLines) * 100))}%)`
				: "";
		// 窄屏从右侧截断：位置与退出方式放在最前。
		return truncateToWidth(
			dim(
				`  Showing detailed transcript${position} · esc/q to exit · ${expandShortcutText()} to toggle · j/k scroll`,
			),
			width,
		);
	}

	invalidate(): void {
		// 主题/字体等外部变化：下一帧整屏重建。
		this.cache = null;
	}
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

let ui: TranscriptUi | undefined;
let unsubscribe: (() => void) | undefined;
let open = false;
let closeOpen: (() => void) | undefined;

/** 浏览层是否打开。 */
export function isTranscriptModeActive(): boolean {
	return open;
}

/** Pi 会把展开键交给它处理的组件：默认编辑器与继承 CustomEditor 的编辑器。 */
function editorFocused(tui: any): boolean {
	const handlers = tui?.focusedComponent?.actionHandlers;
	return handlers instanceof Map && handlers.has(EXPAND_ACTION);
}

function canOpen(tui: any): boolean {
	return (
		config.mode !== "off" &&
		fullscreenLazyTui(tui) &&
		tui.hasOverlay?.() !== true &&
		editorFocused(tui)
	);
}

/** 对话区里是否有 `!` / `!!` 命令的长输出：这类输出用同一个展开键展开。 */
function hasExpandableBashOutput(root: any): boolean {
	let found = false;
	walkComponentTree(root, (value: any) => {
		if (found) return false;
		if (!(value instanceof BashExecutionComponent)) return undefined;
		const component = value as any;
		if (component.status === "running") return undefined;
		const output = typeof component.getOutput === "function" ? component.getOutput() : "";
		if (String(output ?? "").split("\n").length > BASH_PREVIEW_LINES) found = true;
		return undefined;
	});
	return found;
}

function openTranscript(): void {
	if (!ui || open) return;
	open = true;
	void ui
		.custom<void>(
			(tui: any, theme: any, injectedKeybindings: unknown, done: () => void) => {
				setInjectedKeybindings(injectedKeybindings);
				closeOpen = done;
				return new TranscriptView({
					rows: () => Number(tui?.terminal?.rows) || 24,
					items: () => collectTranscriptItems(findChatContainer(getToolMouseTui() ?? tui)),
					signature: () => transcriptSignature(findChatContainer(getToolMouseTui() ?? tui)),
					theme,
					close: done,
					focused: (view) => tui?.focusedComponent === view,
					scrolled: (delta, bodyHeight) => followScreenSelection(tui, delta, bodyHeight),
				});
			},
			{
				overlay: true,
				overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%", margin: 0 },
			},
		)
		.finally(() => {
			open = false;
			closeOpen = undefined;
		});
}

function handleInput(data: string): { consume?: boolean } | undefined {
	if (open) return undefined;
	if (!keybindings().matches(data, EXPAND_ACTION)) return undefined;
	const tui = getToolMouseTui();
	if (!canOpen(tui)) return undefined;
	// 按键释放事件只吞掉，不再开层，也不交给 Pi 重复处理。
	if (isKeyRelease(data)) return { consume: true };
	// 有可展开的 ! 输出时把键还给 Pi，由它展开/收起命令行输出。
	if (hasExpandableBashOutput(tui)) return undefined;
	openTranscript();
	return { consume: true };
}

/** 装上展开键拦截；重复安装先拆旧的。 */
export function installTranscriptMode(ctx: any): void {
	teardownTranscriptMode();
	if (ctx?.mode !== "tui" || !ctx?.hasUI) return;
	const candidate = ctx.ui as TranscriptUi | undefined;
	if (typeof candidate?.onTerminalInput !== "function" || typeof candidate.custom !== "function")
		return;
	ui = candidate;
	unsubscribe = candidate.onTerminalInput(handleInput);
}

export function teardownTranscriptMode(): void {
	closeOpen?.();
	unsubscribe?.();
	unsubscribe = undefined;
	ui = undefined;
}
