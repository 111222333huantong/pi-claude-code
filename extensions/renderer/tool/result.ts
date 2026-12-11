import { inspect } from "node:util";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { oneLine } from "../../utils/format.ts";
import { sanitizeToolResultText } from "../../utils/tool-result-sanitize.ts";

const TOOL_VIEWPORT_WIDTH_RATIO = 0.8;
/** 宽屏右侧留白上限：比例留白超过这么多列时改用固定留白。 */
const TOOL_VIEWPORT_MAX_GUTTER = 24;

export function toolViewportWidth(width: number): number {
	return Math.max(
		1,
		Math.floor(width * TOOL_VIEWPORT_WIDTH_RATIO),
		Math.floor(width) - TOOL_VIEWPORT_MAX_GUTTER,
	);
}

/** 行级转换包装的缓存键。 */
type LineRenderCache = {
	width: number;
	source: readonly string[];
	signature: string;
	output: string[];
};

const lineSignature = (lines: readonly string[]): string =>
	lines.length === 0 ? "" : lines.join("\u0000");

/**
 * 行级转换包装的缓存层。pi 在内容变化（打字/流式）时会丢掉整树布局缓存并重新
 * 调用子组件 render；这里的包装是普通对象，不参与 pi 的 Container 缓存，
 * 每帧重跑 truncateToWidth（逐字符解析 ANSI）是长会话卡顿的主因。
 * 以「宽度 + 输出行」缓存：数组引用不变直接复用；引用变了再用 join 签名
 * 比较内容，命中同样复用。
 */
function lineTransformComponent(
	component: any,
	sourceWidth: (width: number) => number,
	transform: (line: string, width: number) => string,
): any {
	const caches = new Map<number, LineRenderCache>();
	const CACHE_LIMIT = 4;
	const compute = (lines: readonly string[], width: number): string[] => {
		const cache = caches.get(width);
		if (cache) {
			if (cache.source === lines) return cache.output;
			const signature = lineSignature(lines);
			if (cache.signature === signature) {
				cache.source = lines;
				return cache.output;
			}
			const output = lines.map((line: string) => transform(line, width));
			cache.source = lines;
			cache.signature = signature;
			cache.output = output;
			return output;
		}
		const signature = lineSignature(lines);
		const output = lines.map((line: string) => transform(line, width));
		caches.set(width, { width, source: lines, signature, output });
		if (caches.size > CACHE_LIMIT) {
			const oldest = caches.keys().next().value;
			if (oldest !== undefined) caches.delete(oldest);
		}
		return output;
	};
	const wrapped: Record<string, unknown> = {
		render(width: number): string[] {
			const lines = component.render(sourceWidth(width));
			if (!Array.isArray(lines)) return lines;
			return compute(lines, width);
		},
		invalidate: () => {
			caches.clear();
			component.invalidate?.();
		},
	};
	// 内层 diff 声明的 remainder 行：鼠标层只能看到这个包装组件。
	if (typeof component.isCollapsedHintLine === "function") {
		wrapped.isCollapsedHintLine = (line: string) => component.isCollapsedHintLine(line);
	}
	return wrapped;
}

/** 与默认工具结果相同的一级缩进包装。子组件只扣始终加上的 1 列；↳ 行多出的 2 列由 truncateToWidth 吃掉。 */
export function insetComponent(component: any): any {
	return lineTransformComponent(
		component,
		(width) => Math.max(1, width - 1),
		(line, width) => {
			const nestedMarker = line.replace(/^((?:\x1b\[[0-?]*[ -/]*[@-~])*)↳/, "$1  ↳");
			return truncateToWidth(` ${nestedMarker}`, Math.max(0, width), "");
		},
	);
}

/**
 * 展开卡内嵌组件：`↳` 行右移 2 格（Box pad 1 + 2 = 标题文字列），其余行贴左。
 * 与折叠态 insetComponent 的 `   ↳` 同一视觉列。
 */
export function expandedBodyComponent(component: any): any {
	return lineTransformComponent(
		component,
		(width) => width,
		(line, width) =>
			truncateToWidth(
				line.replace(/^((?:\x1b\[[0-?]*[ -/]*[@-~])*)↳/, "$1  ↳"),
				Math.max(0, width),
				"",
			),
	);
}

function rawTextFromResult(result: any): string {
	return Array.isArray(result?.content)
		? result.content
				.filter((item: any) => item?.type === "text")
				.map((item: any) => String(item.text ?? ""))
				.join("\n")
		: "";
}

function detailsFromResult(result: any): string {
	if (result?.details === undefined) return "";
	const details =
		typeof result.details === "string"
			? result.details
			: inspect(result.details, { depth: 8, breakLength: 100, compact: false });
	return sanitizeToolResultText(details, 16_384);
}

export function textFromResult(result: any, expanded = false): string {
	// Compact previews only need short text; bound sanitize work.
	const content = sanitizeToolResultText(rawTextFromResult(result), 16_384);
	const details = detailsFromResult(result);
	if (!content) return details;
	if (!expanded || !details || details === content) return content;
	return `${content}\nDetails:\n${details}`;
}

/**
 * 运行中 shell 尾预览专用：先保留尾部窗口再清理终端序列。
 *
 * `textFromResult` 的 16KB 上限取的是头部，而 Pi 的 bash 结果本身已经是
 * 「最后 2000 行 / 50KB」；再截头部会让长命令的 live 尾预览停在最多 34KB
 * 之前的输出，后面的新行永远不出现。这里反向取尾部，并丢掉被切开的半行。
 */
export function tailTextFromResult(result: any, maxChars = 16_384): string {
	const text = rawTextFromResult(result);
	if (text.length <= maxChars) return sanitizeToolResultText(text);
	const window = text.slice(-maxChars);
	const newline = window.indexOf("\n");
	return sanitizeToolResultText(newline === -1 ? window : window.slice(newline + 1));
}

/**
 * Pi 的 bash 输出累加器在 `details.truncation.totalLines` 里给出真实总行数
 * （含已被尾部截断丢弃的行）。拿不到时返回 undefined。
 */
export function outputTotalLines(result: any): number | undefined {
	const total = result?.details?.truncation?.totalLines;
	return typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : undefined;
}

/** 中断原文（`This operation was aborted` 等）→ 折叠行收敛为 `Operation aborted`（与 compact-mode 同词）。 */
export function isAbortedResultText(text: string): boolean {
	return /operation was aborted|request was aborted|aborted by user/i.test(text.trim());
}

export function outputLineCount(result: any): number {
	const text = rawTextFromResult(result).replace(/\r\n?/g, "\n").replace(/\n+$/, "");
	if (!text) return 0;
	// 只数换行，不 split：折叠摘要每次重绘都会走到这里。
	let lines = 1;
	let index = text.indexOf("\n");
	while (index !== -1) {
		lines++;
		index = text.indexOf("\n", index + 1);
	}
	return lines;
}

/**
 * SDK 追加在结果末尾的整块通知：`[500 entries limit reached. Use limit=1000 for more]`、
 * `[50.0KB limit reached]`、`[Some lines truncated to 500 chars...]`。多行整行方括号。
 */
const RESULT_NOTICE_BLOCK_RE =
	/\n+\[(?:\d+ (?:entries|matches|results) limit reached[^\]]*|\d+(?:\.\d+)?(?:B|KB|MB|GB) limit reached|Some lines truncated to \d+ chars[^\]]*)\]\s*$/;

/**
 * 结果正文行：去掉末尾的通知块与空行。折叠行的 `N lines` / `N matches` 用它计数，
 * 否则截断场景会把 `[500 entries limit reached...]` 也算成一条结果。
 *
 * 按 result 对象做 WeakMap 缓存：同一张卡反复重绘时不再 split 全文；
 * source 文本变化（流式更新）会重新解析。
 */
const resultBodyLinesCache = new WeakMap<object, { source: string; lines: string[] }>();

export function resultBodyLines(result: any): string[] {
	const source = rawTextFromResult(result);
	const cached =
		result && typeof result === "object" ? resultBodyLinesCache.get(result) : undefined;
	if (cached && cached.source === source) return cached.lines;
	const body = source
		.replace(/\r\n?/g, "\n")
		.replace(RESULT_NOTICE_BLOCK_RE, "")
		.replace(/\n+$/, "");
	const lines = body ? body.split("\n") : [];
	if (result && typeof result === "object") {
		resultBodyLinesCache.set(result, { source, lines });
	}
	return lines;
}

export function countLines(text: string): number {
	return text
		.trim()
		.split("\n")
		.filter((line) => line.trim().length > 0).length;
}

/**
 * 折叠行的结果文案：`N lines returned`（read 说 loaded）、`Done`、失败时首行错误。
 * 单卡折叠行与工具组的子行共用这一处口径；TaskList 的树形摘要不走这里，由调用方先判。
 */
export function collapsedResultSummary(options: {
	result: any;
	toolName: string;
	text: string;
	isError: boolean;
	/** write 结果行缀路径（`Wrote N lines to <path>`），无则只报计数。 */
	path?: string;
}): string {
	const { result, toolName, text, isError, path } = options;
	if (isError) {
		// 72 与原 result.ts 默认一致，保持错误摘要截断宽度。
		return text ? oneLine(text, 72) : "Failed";
	}
	const outputLines = outputLineCount(result) || countLines(text);
	if (!outputLines) return "Done";
	const lines = `${outputLines} ${outputLines === 1 ? "line" : "lines"}`;
	// CC 句子式结果：read/write 用动词句，其余保持（整行 muted 着色不变）。
	if (toolName === "read") return `Read ${lines}`;
	if (toolName === "write") return path ? `Wrote ${lines} to ${path}` : `Wrote ${lines}`;
	return `${lines} returned`;
}

/** 失败种类：用户动作（取消/拒绝/中断，dim 色）与真错误（红）分流。 */
export type ToolFailureKind = "cancelled" | "rejected" | "interrupted" | "error";

const FAILURE_CANCELLED_RE =
	/operation was aborted|request was aborted|aborted by user|cancelled by user|user cancelled|\bcancelled\b|\bcanceled\b/i;
const FAILURE_REJECTED_RE =
	/permission (denied|rejected)|rejected by user|did not approve|approval (was )?(denied|rejected)|not approved/i;
const FAILURE_INTERRUPTED_RE =
	/interrupt requested|execution interrupted|interrupted by user|\binterrupted\b/i;
const FAILURE_PREFIX_RE = /^(error|failed|failure|cancelled|canceled|rejected|interrupted)\s*:/i;

/** 失败文本分类（仅在 isError 时调用）。 */
export function classifyToolFailure(text: unknown): ToolFailureKind {
	const value = String(text ?? "");
	if (FAILURE_CANCELLED_RE.test(value)) return "cancelled";
	if (FAILURE_REJECTED_RE.test(value)) return "rejected";
	if (FAILURE_INTERRUPTED_RE.test(value)) return "interrupted";
	return "error";
}

/** 去 <error> 标签与首尾空白（Claude Code FallbackToolUseErrorMessage 思想）。 */
export function stripFailureTags(text: unknown): string {
	return String(text ?? "")
		.replace(/<\/?error[^>]*>/gi, "")
		.replace(/^[ \t]+|[ \t]+$/g, "");
}

/** 错误归一化：去标签 + 缺前缀补 Error:（取消/拒绝/中断走专用短文案，不经此）。 */
export function normalizeFailureText(text: unknown): string {
	const clean = stripFailureTags(text).trim();
	if (!clean) return "";
	return FAILURE_PREFIX_RE.test(clean) ? clean : `Error: ${clean}`;
}

/** 折叠单行失败文案：用户动作为 dim 短语，真错误归一化后按 72 列单行化。 */
export function failureSummaryText(text: unknown): string {
	const kind = classifyToolFailure(text);
	if (kind === "cancelled" || kind === "interrupted") return "Operation aborted";
	if (kind === "rejected") return "Permission rejected";
	const normalized = normalizeFailureText(text);
	if (!normalized) return "Failed";
	return oneLine(normalized, 72);
}
/**
 * 工具耗时：不到 1 秒报毫秒，分钟级起带上分/时。
 * 只报到秒的话，几分钟的长命令会显示成 `300.0s`。
 */
export function formatToolDuration(ms: number): string {
	const seconds = ms / 1000;
	if (seconds < 1) return `${Math.round(ms)}ms`;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const totalSeconds = Math.floor(seconds);
	const minutes = Math.floor(totalSeconds / 60);
	const remainder = totalSeconds % 60;
	if (minutes < 60) return `${minutes}m ${remainder}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}
/** 截断体末行 `… N more lines` 旁的展开提示，点击打开全量预览。 */
export const SHOW_MORE_LABEL = "· click to show more";

/** 折叠结果行：`   ↳ <body>`。 */
export function renderCollapsedToolResult(body: string, collapsedHint = ""): string {
	return `   ↳ ${body}${collapsedHint}`;
}

export function renderCollapsedToolResultToWidth(
	body: string,
	collapsedHint: string,
	width: number,
	prefix = "   ↳ ",
): string {
	const previewWidth = toolViewportWidth(width);
	const bodyWidth = Math.max(1, previewWidth - visibleWidth(prefix) - visibleWidth(collapsedHint));
	return truncateToWidth(
		prefix + middleTruncateToWidth(body, bodyWidth) + collapsedHint,
		previewWidth,
		"",
	);
}

/** 从头截断到宽度（保留开头、省略尾部），不插入 ANSI reset（背景卡片下安全）。 */
export function headTruncateToWidth(text: string, width: number): string {
	if (visibleWidth(text) <= width) return text;
	if (width <= 1) return "…";
	let left = "";
	for (const char of Array.from(text)) {
		if (visibleWidth(`${left}…${char}`) > width) break;
		left += char;
	}
	return `${left}…`;
}

/** 截断到宽度时保留首尾内容（渲染折叠行与工具标题用）。 */
export function middleTruncateToWidth(text: string, width: number): string {
	if (visibleWidth(text) <= width) return text;
	if (width <= 1) return "…";
	const chars = Array.from(text);
	const leftWidth = Math.ceil((width - 1) / 2);
	let left = "";
	let right = "";
	for (const char of chars) {
		if (visibleWidth(left + char) > leftWidth) break;
		left += char;
	}
	for (const char of chars.reverse()) {
		if (visibleWidth(`${left}…${char}${right}`) > width) break;
		right = char + right;
	}
	return `${left}…${right}`;
}
