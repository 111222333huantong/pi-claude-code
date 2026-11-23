import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
	ExtensionAPI,
	MarkdownTransformContext,
	Theme,
} from "@earendil-works/pi-coding-agent";
import { hyperlink } from "@earendil-works/pi-tui";
import { diagramKind, render as renderMermaid, sourceBox } from "grok-mermaid";
import { getMarkdownPrototype } from "../compat/pi-internals.ts";
import { installCodeBlockBox } from "./tool/code-block.ts";

// ============================================================================
// markdownTheme 视觉增强（OpenCode 风）
// ============================================================================
//
// pi 的 getMarkdownTheme() 只用 mdCode 做前景色——行内 code 与普通文本视觉
// 区分度低。OpenCode 给 code 套一层「8% base 色背景」胶囊，一眼可辨。
//
// 实现：ESM module namespace 冻结，`getMarkdownTheme` 不可覆写。改为 patch
// `Markdown.prototype.render`——进函数时把 `this.theme.code` 换成
// `theme.bg("selectedBg", original(text))`，出函数还原。每次 render 独立
// 包一层，不影响同一个 markdownTheme 在其他实例上的复用。
//
// theme 字段是 TS private 但 JS 运行时可访问；session_start 时抓
// ctx.ui.theme 存模块级，markdownTheme 用它包 code 背景。

type MarkdownThemeShape = {
	code?: (text: string) => string;
};

const CODE_BG_PATCHED = Symbol.for("pi-claude-code:markdown-code-bg");

let activeTheme: Theme | undefined;
let activeCwd: string | undefined;

// ============================================================================
// ./path 行内 code → OSC8 文件链接（OpenCode inlineCodeKind 移植）
// ============================================================================
//
// OpenCode 的 markdown CSS 在 `:not(pre)>code` 里看到「看起来是文件路径」的
// 文本时，给 `<code>` 加 `code-path` class → 点击走 IDE 打开。判定条件：
//   - 以 `./`、`../`、`~/` 开头
//   - 或匹配常见文件名白名单（README、Makefile、Dockerfile 等）
//   - 存在该文件才变色（不存在的路径保持普通 code 样式）
//
// TUI 版：codespan 渲染阶段把文本包 OSC8 file:// 超链接。判定保守——
// 只认 `./`、`../`、`~/`、绝对路径 `/`、`README`/`Makefile`/`Dockerfile` 等
// 强信号；用 existsSync 验证文件真实存在，不存在则保持原样。
//
// 复用 codespan 的 theme.code 出口——我们已经在 patchedRender 里 wrap
// theme.code 做背景胶囊，顺手把路径检测也放这里。

const PATH_LIKE_RE =
	/^(?:\.{1,2}\/|~\/|\/(?!\/)|(?:README|Makefile|Dockerfile|LICENSE|CHANGELOG|CONTRIBUTING|package\.json|tsconfig\.json|Cargo\.toml|go\.mod|requirements\.txt|setup\.py|pyproject\.toml)(?:\.[a-zA-Z]+)?$)/;

/** 判 text 像文件路径（保守，减少误判）。 */
export function looksLikePath(text: string): boolean {
	if (!text || text.length > 256) return false;
	// 排除明显非 path：含空格、控制字符、ANSI
	if (/[\s\x00-\x1f]/.test(text)) return false;
	return PATH_LIKE_RE.test(text);
}

/** 把 text 解析成 cwd 下的绝对路径，存在返回 file:// URL。 */
export function resolvePathUrl(text: string, cwdOverride?: string): string | undefined {
	const cwd = cwdOverride ?? activeCwd ?? process.cwd();
	let abs: string;
	try {
		if (text.startsWith("~/")) {
			const home = process.env.HOME ?? "";
			if (!home) return undefined;
			abs = resolve(home, text.slice(2));
		} else if (isAbsolute(text)) {
			abs = text;
		} else {
			abs = resolve(cwd, text);
		}
	} catch {
		return undefined;
	}
	if (!existsSync(abs)) return undefined;
	try {
		return pathToFileURL(abs).toString();
	} catch {
		return undefined;
	}
}

function installMarkdownThemeEnhance(pi: ExtensionAPI): void {
	const prototype = getMarkdownPrototype() as
		| ({ theme?: MarkdownThemeShape } & Record<string | symbol, unknown>)
		| undefined;
	if (!prototype) return;
	if ((prototype.render as unknown as Record<symbol, unknown>)?.[CODE_BG_PATCHED]) return;

	// session_start 时抓 ctx.ui.theme 存模块级，markdownTheme 用它包 code 背景。
	if (typeof pi.on === "function") {
		pi.on("session_start", (_event, ctx) => {
			activeTheme = ctx.ui.theme as Theme;
			activeCwd = ctx.cwd as string | undefined;
		});
		pi.on("session_shutdown", () => {
			activeTheme = undefined;
			activeCwd = undefined;
		});
	}

	const original = prototype.render as unknown as ((width: number) => string[]) | undefined;
	if (typeof original !== "function") return;

	prototype.render = function patchedRender(
		this: { theme?: MarkdownThemeShape },
		width: number,
	): string[] {
		const themeObj = this.theme as (MarkdownThemeShape & Record<symbol, unknown>) | undefined;
		const inner = themeObj?.code;
		const theme_ = activeTheme;
		const bgFn =
			theme_ && typeof theme_.bg === "function"
				? (text: string) => theme_.bg("selectedBg", text)
				: undefined;
		const canEnhance =
			typeof inner === "function" && typeof bgFn === "function" && !themeObj?.[CODE_BG_PATCHED];
		if (!canEnhance) return original.call(this, width);
		try {
			themeObj![CODE_BG_PATCHED] = true;
			themeObj!.code = (text: string) => {
				const styled = bgFn(inner(text));
				// ./path → OSC8 file:// 链接（OpenCode inlineCodeKind 移植）
				if (looksLikePath(text)) {
					const url = resolvePathUrl(text);
					if (url) {
						try {
							return hyperlink(styled, url);
						} catch {
							return styled;
						}
					}
				}
				return styled;
			};
		} catch {
			return original.call(this, width);
		}
		try {
			return original.call(this, width);
		} finally {
			if (themeObj) {
				themeObj.code = inner;
				delete themeObj[CODE_BG_PATCHED];
			}
		}
	} as unknown as typeof original;

	(prototype.render as unknown as Record<symbol, unknown>)[CODE_BG_PATCHED] = true;
}

// ============================================================================
// Mermaid 方言渲染
// ============================================================================

// 标准 ```mermaid 交给 Pi 内置渲染器（1.5.1 起支持饼图、自定义样式、可点击标签，
// 也会画在展开的 summary 里）；这里只补 grok-mermaid 才认的方言 fence。
const DIAGRAM_FENCE =
	/^(`{3,})\s*(statediagram|statediagram-v2|classdiagram|classdiagram-v2|erdiagram|sequencediagram)\s*$/i;
const FENCE_OPEN = /^(`{3,})/;
const FENCE_CLOSE = /^`{3,}\s*$/;

/** 把一行图内容包成行内代码（保持空格与框线字符对齐）。 */
function codeSpan(line: string): string {
	const content = line || "\u00a0";
	const longestRun = Math.max(0, ...Array.from(content.matchAll(/`+/g), (m) => m[0].length));
	const fence = "`".repeat(longestRun + 1);
	const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
	return `${fence}${padding}${content}${padding}${fence}`;
}

/** 渲染失败或图宽超出终端宽度时，把源码包进带标题的框里显示。 */
function framedSource(src: string, width: number): string {
	const box = sourceBox(src, Math.max(8, width - 2));
	return `\`\`\`\n${box.plain.join("\n")}\n\`\`\``;
}

/** 解析 ```diagram 代码块，返回 { 源码, 块内行数 }；未闭合返回 null。 */
function collectFence(lines: string[], i: number): { diagram: string; next: number } | null {
	const open = lines[i].match(FENCE_OPEN)?.[0] ?? "```";
	const src: string[] = [];
	let j = i + 1;
	while (j < lines.length) {
		if (lines[j].match(FENCE_CLOSE) && lines[j].startsWith(open)) {
			return { diagram: src.join("\n"), next: j + 1 };
		}
		src.push(lines[j]);
		j++;
	}
	return null; // 未闭合：放弃转换，保持原文
}

// ============================================================================
// 圈数字 → 半角括号
// ============================================================================

// Nerd Font 补丁字形（U+2460-U+2473）ink 超界，DirectWrite 下渲染会压住相邻字符；
// 转成 ASCII "(n)" 后任何字体下宽度一致。U+2460-U+2473 连续，差值即序号。
const CIRCLED_RE = /[①-⑳]/g;

const BLOCKQUOTE_PREFIX = /^ {0,3}>[ \t]?/;
const CODE_FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const CODE_FENCE_CLOSE = /^ {0,3}(`+|~+)[ \t]*$/;

type MarkdownFence = { marker: string; blockquoteDepth: number };

function parseFenceLine(line: string): { blockquoteDepth: number; content: string } {
	let content = line;
	let blockquoteDepth = 0;
	while (BLOCKQUOTE_PREFIX.test(content)) {
		content = content.replace(BLOCKQUOTE_PREFIX, "");
		blockquoteDepth++;
	}
	return { blockquoteDepth, content };
}

function scanMarkdownFence(
	line: string,
	fence: MarkdownFence | undefined,
): { protected: boolean; fence: MarkdownFence | undefined } {
	const parsed = parseFenceLine(line);
	if (fence && parsed.blockquoteDepth >= fence.blockquoteDepth) {
		const close = parsed.content.match(CODE_FENCE_CLOSE)?.[1];
		const closed =
			parsed.blockquoteDepth === fence.blockquoteDepth &&
			close?.[0] === fence.marker[0] &&
			close.length >= fence.marker.length;
		return { protected: true, fence: closed ? undefined : fence };
	}
	const marker = parsed.content.match(CODE_FENCE_OPEN)?.[1];
	return {
		protected: Boolean(marker),
		fence: marker ? { marker, blockquoteDepth: parsed.blockquoteDepth } : undefined,
	};
}

function deCircled(markdown: string): string {
	let fence: MarkdownFence | undefined;
	return markdown
		.split("\n")
		.map((line) => {
			const scanned = scanMarkdownFence(line, fence);
			fence = scanned.fence;
			if (scanned.protected) return line;
			return line.replace(CIRCLED_RE, (ch) => `(${ch.codePointAt(0)! - 0x2460 + 1})`);
		})
		.join("\n");
}

// 键帽数字（1 + U+FE0F + U+20E3）与 dingbat 数字（U+2776 起）在无 emoji
// 字体的终端下显示为方框；转成 ASCII "(n)"，与 deCircled 同约定。
// 模型爱用键帽做序号，终端缺 U+20E3 字形即变方框。
// 注意：此处不用 /…/ 字面量写不可见字符（传输层易吞），一律 fromCharCode 组装。
const VS16 = String.fromCharCode(0xfe0f);
const KEYCAP_MARK = String.fromCharCode(0x20e3);
const KEYCAP_RE = new RegExp(`([0-9#*])${VS16}?${KEYCAP_MARK}`, "g");
const DINGBAT_RANGES: Array<[number, number]> = [
	[0x2776, 10], // ❶-❿
	[0x2780, 10], // ➀-➉
	[0x278a, 10], // ➊-➓
];

function deKeycap(markdown: string): string {
	let out = markdown.replace(KEYCAP_RE, "($1)");
	out = out.replace(new RegExp(String.fromCodePoint(0x1f51f), "gu"), "(10)");
	for (const [base, count] of DINGBAT_RANGES) {
		const pattern = new RegExp(
			`[\\u{${base.toString(16)}}-\\u{${(base + count - 1).toString(16)}}]`,
			"gu",
		);
		out = out.replace(pattern, (ch) => `(${ch.codePointAt(0)! - base + 1})`);
	}
	return out;
}

// ============================================================================
// 用户消息数学公式（native-first：定界符形式全部透传 Pi 原生 LaTeX）
// ----------------------------------------------------------------------------
// Pi 原生（Markdown renderLatex，默认开启）对 `$…$` / `\(…\)` / `$$…$$` /
// `\[…\]` 渲染更好（竖排分数、Σ 上下标排版），且 `$5` / 蛇形命名等 guard 齐全，
// 因此定界符形式不再预转换（c7074c5 的压平逻辑已删除）。
// 仅保留两样无原生兜底的东西：
//  1. \begin{equation|align|aligned} 环境 → $$ 块改写（原生 block tokenizer
//     只认 $$ 与 \[，独立环境块会原文泄漏）；
//  2. 无定界符紧凑单段（如整行只有一个 \frac）的旧 Unicode 转换（回归保护）。
// 生效范围：围栏代码块与行内代码一律跳过；`$$` / `\[…\]` 区域内的嵌套环境不动；
// 未闭合环境不动；$5 价格、C:\opencode 路径等非数学形状一律放过。
// ============================================================================

const MATH_COMMANDS: Record<string, string> = {
	alpha: "α",
	beta: "β",
	gamma: "γ",
	Gamma: "Γ",
	delta: "δ",
	Delta: "Δ",
	epsilon: "ε",
	varepsilon: "ε",
	zeta: "ζ",
	eta: "η",
	theta: "θ",
	Theta: "Θ",
	vartheta: "ϑ",
	iota: "ι",
	kappa: "κ",
	lambda: "λ",
	Lambda: "Λ",
	mu: "μ",
	nu: "ν",
	xi: "ξ",
	Xi: "Ξ",
	pi: "π",
	Pi: "Π",
	rho: "ρ",
	varrho: "ϱ",
	sigma: "σ",
	Sigma: "Σ",
	tau: "τ",
	upsilon: "υ",
	Upsilon: "Υ",
	phi: "φ",
	varphi: "φ",
	Phi: "Φ",
	chi: "χ",
	psi: "ψ",
	Psi: "Ψ",
	omega: "ω",
	Omega: "Ω",
	pm: "±",
	mp: "∓",
	times: "×",
	cdot: "·",
	div: "÷",
	ast: "*",
	le: "≤",
	leq: "≤",
	ge: "≥",
	geq: "≥",
	neq: "≠",
	ne: "≠",
	approx: "≈",
	sim: "∼",
	propto: "∝",
	infty: "∞",
	partial: "∂",
	nabla: "∇",
	sum: "Σ",
	prod: "Π",
	int: "∫",
	sqrt: "√",
	to: "→",
	rightarrow: "→",
	leftarrow: "←",
	leftrightarrow: "↔",
	in: "∈",
	notin: "∉",
	cup: "∪",
	cap: "∩",
	subset: "⊂",
	subseteq: "⊆",
	superset: "⊃",
	superseteq: "⊇",
	wedge: "∧",
	vee: "∨",
	forall: "∀",
	exists: "∃",
	emptyset: "∅",
	degree: "°",
};

function replaceMathGroups(text: string): string {
	return text
		.replace(
			/\\(?:text|mathrm|operatorname|mathbf|boldsymbol|bm|mathit|mathsf|mathtt)\{([^{}]*)\}/g,
			"$1",
		)
		.replace(/\\mathbb\{R\}/g, "ℝ")
		.replace(/\\mathbb\{N\}/g, "ℕ")
		.replace(/\\mathbb\{Z\}/g, "ℤ")
		.replace(/\\mathbb\{Q\}/g, "ℚ")
		.replace(/\\mathbb\{C\}/g, "ℂ");
}

function readMathGroup(text: string, start: number): { content: string; end: number } | undefined {
	let open = start;
	while (open < text.length && /\s/.test(text[open])) open++;
	if (text[open] !== "{") return undefined;
	let depth = 1;
	for (let index = open + 1; index < text.length; index++) {
		const char = text[index];
		if (char === "{") depth++;
		else if (char === "}") {
			depth--;
			if (depth === 0) return { content: text.slice(open + 1, index), end: index + 1 };
		}
	}
	return undefined;
}

function replaceMathFractions(text: string): string {
	let output = "";
	let index = 0;
	while (index < text.length) {
		const command = ["\\frac", "\\dfrac", "\\tfrac"].find((candidate) =>
			text.startsWith(candidate, index),
		);
		if (!command) {
			output += text[index];
			index++;
			continue;
		}
		const numerator = readMathGroup(text, index + command.length);
		const denominator = numerator ? readMathGroup(text, numerator.end) : undefined;
		if (!numerator || !denominator) {
			output += text[index];
			index++;
			continue;
		}
		output += `(${replaceMathFractions(numerator.content)})/(${replaceMathFractions(denominator.content)})`;
		index = denominator.end;
	}
	return output;
}

/** LaTeX 片段 → 单行 Unicode 文本（multiline=false）或多行（true）。 */
function formatMathForDisplay(raw: string, multiline = true): string {
	let text = raw.replace(/\\\\/g, "\n");
	text = text.replace(/\\(?:begin|end)\{[^{}]+\}/g, "").replace(/&/g, "");
	text = replaceMathGroups(text);
	text = replaceMathFractions(text);
	text = text.replace(/\\sqrt\s*\{([^{}]+)\}/g, "√($1)");
	text = text.replace(/\\([A-Za-z]+)/g, (match, name: string) => MATH_COMMANDS[name] ?? match);
	text = text.replace(/\\(?:left|right|big|Big|bigg|Bigg)/g, "");
	text = text.replace(/_\{([^{}]+)\}/g, "_$1").replace(/\^\{([^{}]+)\}/g, "^$1");
	text = text
		.replace(/[{}]/g, "")
		.replace(/\\[,;!]/g, " ")
		.replace(/\\ /g, " ");
	text = text.replace(/[ \t]+/g, " ").replace(/\s*([=+\-×·÷<>≤≥≈≠|])\s*/g, " $1 ");
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
		.filter(Boolean);
	return multiline ? lines.join("\n") : lines.join(" ");
}

/** 原生已能处理的定界符区域：改写环境前先掩码，避免破坏嵌套。 */
const NATIVE_MATH_SPAN_RE = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g;
/** 行内代码段：掩码保护。 */
const INLINE_CODE_SPAN_RE = /`[^`\n]*`/g;
/** 可改写为 $$ 块的环境（旧 USER_DISPLAY_DELIMITERS 的环境子集）。 */
const DISPLAY_ENV_RE = /\\begin\{(equation\*?|align\*?|aligned)\}([\s\S]*?)\\end\{\1\}/g;
const MASK_TAG = "\uE000";

function maskSpans(text: string, re: RegExp): { text: string; slots: string[] } {
	const slots: string[] = [];
	const masked = text.replace(re, (span) => {
		slots.push(span);
		return `${MASK_TAG}${slots.length - 1}${MASK_TAG}`;
	});
	return { text: masked, slots };
}

function unmaskSpans(text: string, slots: string[]): string {
	return text.replace(new RegExp(`${MASK_TAG}(\\d+)${MASK_TAG}`, "g"), (m, i: string) => {
		const slot = slots[Number(i)];
		return slot === undefined ? m : slot;
	});
}

/**
 * `\begin{equation|align|aligned}…\end{…}`（闭合对）→ `$$…$$`，交给原生竖排。
 * 围栏代码块、掩码区（原生定界符区域、行内代码）与未闭合环境保持原文。
 */
export function rewriteDisplayEnvironments(markdown: string): string {
	if (!markdown.includes("\\begin")) return markdown;
	const lines = markdown.split("\n");
	const out: string[] = [];
	let inFence = false;
	let prose: string[] = [];
	const flushProse = () => {
		if (prose.length === 0) return;
		out.push(rewriteEnvInProse(prose.join("\n")));
		prose = [];
	};
	for (const line of lines) {
		if (/^```/.test(line)) {
			flushProse();
			inFence = !inFence;
			out.push(line);
		} else if (inFence) {
			out.push(line);
		} else {
			prose.push(line);
		}
	}
	flushProse();
	return out.join("\n");
}

/** 单个散文块内的环境改写（调用方已保证不在围栏内）。 */
function rewriteEnvInProse(block: string): string {
	const native = maskSpans(block, NATIVE_MATH_SPAN_RE);
	const masked = maskSpans(native.text, INLINE_CODE_SPAN_RE);
	const rewritten = masked.text.replace(DISPLAY_ENV_RE, (match, _env: string, body: string) =>
		body.trim() ? `$$\n${body.trim()}\n$$` : match,
	);
	return unmaskSpans(unmaskSpans(rewritten, masked.slots), native.slots);
}

function userTextLooksLikeMarkdown(text: string): boolean {
	if (/\r?\n\s*\r?\n/.test(text)) return true;
	if (/^#{1,6}\s/m.test(text) || /```/.test(text)) return true;
	if (/^\s*[-*+]\s/m.test(text) || /^\s*\d+\.\s/m.test(text)) return true;
	if (/https?:\/\//.test(text)) return true;
	return false;
}

/** 紧凑单段表达式（如整行只有一个 \frac）整体转换；文章/路径/标点句一律放过。 */
function shouldFormatUserStandaloneMath(text: string): boolean {
	const plain = text.trim();
	if (!plain?.includes("\\")) return false;
	// $ 包裹的走行内路径，避免定界符残留。
	if (/\$[^$\n]+\$/.test(plain)) return false;
	// \(…\) / \[…\] 定界的交给原生（旧行内/块级路径删除后，此处必须显式豁免）。
	if (/\\\s*[([]/.test(plain)) return false;
	if (userTextLooksLikeMarkdown(text)) return false;
	if (plain.length > 600 || plain.split(/\r?\n/).length > 3) return false;
	if (
		/\\(?:frac|dfrac|tfrac|sqrt|left|right|begin|end|partial|boldsymbol|bm|mathrm|mathbf|mathit|mathsf|mathtt|mathbb|sigma|epsilon|delta|gamma|Gamma|Delta|theta|Theta|pi|Pi|rho|varrho|tau|phi|varphi|Psi|psi|omega|Omega|alpha|beta|mu|nu|xi|chi|sum|prod|int|to|rightarrow|leftarrow|leftrightarrow|infty)/.test(
			plain,
		)
	) {
		return true;
	}
	// \opencode 这类路径与带句号的散文：要求既有上下标又有命令才认。
	if (!/[_^]/.test(plain) || !/\\[A-Za-z]+/.test(plain)) return false;
	return !/[.!?]\s/.test(plain) && plain.length <= 240;
}

/**
 * 用户消息数学：定界符形式（$…$ / $$…$$ / \[…\] / \(…\)）全部透传 Pi 原生；
 * 仅保留无定界符紧凑单段的旧 Unicode 转换（c7074c5 回归保护），且已定界
 * （$$ / \[ 开头）的块直接跳过，避免二次改写。
 */
function renderUserMath(markdown: string): string {
	if (!markdown.includes("\\")) return markdown;
	const lines = markdown.split("\n");
	const out: string[] = [];
	let inFence = false;
	let prose: string[] = [];
	const flushProse = () => {
		if (prose.length === 0) return;
		const block = prose.join("\n");
		let converted = block;
		if (!/^\s*(\$\$|\\\[)/.test(block) && shouldFormatUserStandaloneMath(block)) {
			converted = formatMathForDisplay(block, true);
		}
		out.push(converted);
		prose = [];
	};
	for (const line of lines) {
		if (/^```/.test(line)) {
			flushProse();
			inFence = !inFence;
			out.push(line);
		} else if (inFence) {
			out.push(line);
		} else {
			prose.push(line);
		}
	}
	flushProse();
	return out.join("\n");
}

// ============================================================================
// 跨行链接规整
// ============================================================================

// \x1b 排除：Pi 的带颜色 Mermaid 输出把每行包成含 ANSI SGR（\x1b[...m）的 code span，
// 转义序列里的 `[` 不能当成链接起点，否则匹配会从第一个转义跨行直到后面真正的 `](`，
// 把图和之后的段落全压成一行（#84）。
const MULTILINE_LINK_RE = /(?<!\x1b)\[([^\]\n\x1b]*(?:\n[^\]\n\x1b]*)+)\](?=\()/g;

/** 防止 Markdown 跨行链接把行尾填充空格纳入 OSC 8 点击区。 */
function normalizeMultilineLinks(markdown: string): string {
	const out: string[] = [];
	let prose: string[] = [];
	let fence: MarkdownFence | undefined;
	const flush = () => {
		if (prose.length === 0) return;
		out.push(
			prose.join("\n").replace(MULTILINE_LINK_RE, (_match, label: string) => {
				const normalized = label.replace(/[ \t]*\n[ \t]*/g, " ").trim();
				return `[${normalized}]`;
			}),
		);
		prose = [];
	};
	for (const line of markdown.split("\n")) {
		const scanned = scanMarkdownFence(line, fence);
		const opening = !fence && scanned.fence;
		const closing = fence && !scanned.fence;
		fence = scanned.fence;
		if (opening || closing) flush();
		if (scanned.protected) out.push(line);
		else prose.push(line);
	}
	flush();
	return out.join("\n");
}

// ============================================================================
// 注册
// ============================================================================

export const MARKDOWN_ENHANCE_MESSAGE_TYPES = [
	"user",
	"assistant",
	"assistant-thinking",
	"custom",
	"summary",
] as const;

// ============================================================================
// 黏行 markdown 修复（SWE-2 / RL 后模型常见缺陷）
// ============================================================================
//
// 症状：模型输出里 `##`、表格、``` 紧贴前一行非空字符，marked 按规则不识别，
// 整段退化为纯文本。例如 SWE-2 实际产出：
//   `...可能不一样：##你想要的"渲染"是哪种？**A.占位符...`
//   `...粘贴即卡”。##三个选择|选项|效果||---|---|`
//
// 修复策略（保守，只在确证是 markdown 结构时插换行）：
//   1. `##`/`###`/`####`/`#####`/`######` 在**行中**出现，且后面跟至少一个
//      非空白非`#`字符 → 前面补 `\n\n`（marked 要求标题独占一行）
//   2. 行中首次出现 `|` 且**这一行**匹配 `\|(.+\|)+` 表头形状，且**下一行**
//      是 `\s*\|[\s\-|:]+\|\s*$` 分隔行 → 表头前补 `\n\n`
//   3. ` ``` `（3+ 反引号）出现在行中，后面跟语言标识或换行 → 前补 `\n\n`
//
// 不做：
//   - 不拆 `##` 出现在代码块/行内代码里（用 fence 状态判断）
//   - 不改 user 消息（用户可能就是要显示 `##` 字面量）
//   - 流式中不跑（每帧重排代价大，等完成后一次性修复）
//   - 不处理 `[#image N]` 等占位符（没有 ##/table 结构，自然跳过）
//
// 恒等：输入已经分行规范的 markdown，输出与输入逐字符相同。

/** 标题候选：`##` 到 `######`，后面必须接非`#`字符（`##` 或 `## 标题` 都合法）。 */
const RESCUE_HEADING_RE = /(#{2,6})(?=[^#])/g;
/** 表格分隔行：`|---|:---:|---:|` 允许空白、对齐冒号。 */
const RESCUE_TABLE_SEP_RE = /^\s*\|[\s\-:|]+\|\s*$/;
/** 代码块 fence 开头：` ``` `（3+），允许缩进 ≤3，后面只能跟语言/标题。 */
const RESCUE_FENCE_RE = /^( {0,3})(`{3,}|~{3,})([^`~]*)$/;

/**
 * 把「黏在上一行」的 markdown 结构前补一个空行。
 * 逐行处理，fences 状态跟踪，只在普通段落中做。
 */
export function rescueInlineStructure(markdown: string): string {
	const lines = markdown.split("\n");
	const out: string[] = [];
	let inFence = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		// fence 判定要求整行是 ```...（可选语言/标题）。
		// 后面跟非语言字符（如 ```**bold**）的视同普通行，否则会把
		// 后续内容错吞成 fence 内容。RESCUE_FENCE_RE 已限制第三组不能含 `~。
		const fenceMatch = line.match(RESCUE_FENCE_RE);
		if (fenceMatch) {
			const rest = fenceMatch[3]!.trim();
			// 关 fence 行：只剩 ```（或对应 ~）后面无内容
			const isClose = rest === "";
			if (!inFence) {
				// 开 fence 要求 rest 是「像 language/infostring」——
				// ```ts / ```js foo=1 合法；```**bold** / ```因为当时注释 不是。
				// 启发：不含强调/括号字符，且 rest 长度 ≤ 30（language 不会这么长）。
				const looksLikeInfo = !/[*_[\]{}()]/.test(rest) && rest.length <= 30;
				if (looksLikeInfo) inFence = true;
			} else if (isClose) {
				inFence = false;
			}
			out.push(line);
			continue;
		}
		if (inFence) {
			out.push(line);
			continue;
		}

		// 检测「本行内是否黏了 markdown 结构」——按从左到右顺序找所有插入点。
		// 同一行可能有多个结构（`foo ## h1 ... ## h2`），需要全部拆开。
		const splits: Array<{ at: number; insert: "\n" | "soft" | " " }> = [];
		const push = (at: number, insert: "\n" | "soft" | " " = "\n") => {
			if (at > 0 && !splits.some((s) => s.at === at)) splits.push({ at, insert });
		};

		// 规则1：行中 ##~###### 标题
		for (const m of line.matchAll(RESCUE_HEADING_RE)) {
			const idx = m.index;
			const prev = idx > 0 ? line[idx - 1]! : "";
			// 行首的 ##：若 ## 后无空格（如 `##标题`），marked 不识别 → 在 ## 后插空格。
			// 行中的 ##：prev 是 `` ` `` 或 `_` 不拆（行内代码/强调），其他情况前补空行。
			const hashes = m[0];
			const after = line.slice(idx + hashes.length);
			const needsSpace = after.length > 0 && !/^\s/.test(after);
			if (idx === 0) {
				if (needsSpace && after.trim()) {
					// `##标题` → `## 标题`
					splits.push({ at: idx + hashes.length, insert: " " });
				}
				continue;
			}
			if (/\s/.test(prev)) continue; // `foo ## bar` 不救
			if (/[`_]/.test(prev)) continue;
			if (!after.trim()) continue;
			// ## 后有空格（`## 标题`）也是合法标题——marked 要求标题独占一行，
			// 所以 prev 非空白时 prev 前补空行；## 后无空格则顺便补上。
			push(idx);
			if (needsSpace) splits.push({ at: idx + hashes.length, insert: " " });
		}

		// 规则2：行中表格分隔 + 表头
		// 情况A：分隔行在下一行，本行第一个 | 前补空行
		if (line.includes("|") && i + 1 < lines.length && RESCUE_TABLE_SEP_RE.test(lines[i + 1]!)) {
			const firstPipe = line.indexOf("|");
			if (firstPipe > 0) {
				const tail = line.slice(firstPipe);
				const cells = tail.split("|").filter((c) => c.trim());
				if (cells.length >= 2) push(firstPipe);
			}
		}
		// 情况B：表头 |h1|h2| 和分隔 |---|---| 黏在同一行
		// （SWE-2 常写成 `...##三个选择|选项|效果||---|---|`）
		// 检测 `|x...||-+`：||后紧跟 - 序列即分隔行起点。
		// 分隔行与表头行必须紧邻（无空行）；表头前面才插空行。
		if (line.includes("|")) {
			// 匹配 `||-+`：前一个 | 是表头末，后一个 | 是分隔行首
			const m2 = /\|\|\s*[-:]/.exec(line);
			if (m2) {
				// 分隔起点 = 第二个 |（m2.index+1 是分隔行首的 |）
				const sepStart = m2.index + 1;
				// 分隔行与表头行紧邻（无空行）→ soft 换行，不插空行
				splits.push({ at: sepStart, insert: "soft" });
				const firstPipe = line.indexOf("|");
				// 表头前有空行才符合规范
				if (firstPipe > 0 && !/\s/.test(line[firstPipe - 1]!)) push(firstPipe);
				// 分隔行后还有数据行（如 `|---|---||bg|有|`）→ 在分隔行末的
				// `||` 后再拆一次，让数据行独占一行
				const afterSep = line.slice(sepStart);
				const sepEnd = afterSep.search(/\|\s*\|/);
				if (sepEnd > 0) {
					const dataStart = sepStart + sepEnd + 1;
					if (dataStart < line.length) splits.push({ at: dataStart, insert: "soft" });
				}
			}
		}

		// 规则3：行中 ``` fence（不在行首，前面有非空字符）
		// search 只返回首个匹配——若行首就是 ```（前面行已拆出），
		// 它会被跳过但后面的 ``` 也要找，所以用 matchAll 全量扫描。
		for (const fm of line.matchAll(/(?<!`)`{3,}(?!`)/g)) {
			const fenceIdx = fm.index!;
			if (fenceIdx === 0) continue;
			const prev = line[fenceIdx - 1]!;
			// 只挡 `` ` ``（行内代码）和 `_`（强调），**~ # 后可拆
			if (!/\s/.test(prev) && !/[`_]/.test(prev)) push(fenceIdx);
		}

		if (splits.length === 0) {
			out.push(line);
			continue;
		}
		// 先按字符级拼接整行：splits 里 ' ' 直接嵌入到当前位置，'\n' 切行。
		// 之前的 out.push 模型会把 `## ` 和标题错拆成两行。
		splits.sort((a, b) => a.at - b.at);
		let cursor = 0;
		let pending = "";
		for (const { at, insert } of splits) {
			pending += line.slice(cursor, at);
			if (insert === "\n") {
				out.push(pending, "");
				pending = "";
			} else if (insert === "soft") {
				out.push(pending);
				pending = "";
			} else if (insert === " ") {
				pending += " ";
			}
			cursor = at;
		}
		out.push(pending + line.slice(cursor));
	}
	return out.join("\n");
}

/** Pure conversion so the package entry point can share Pi's single transformer slot. */
export function transformMarkdown(
	markdown: string,
	context?: Partial<MarkdownTransformContext>,
): string {
	const { messageType, isStreaming = false } = context ?? {};
	// thinking 保持原文；普通回复即使流式中也先关闭跨行链接的空白点击区。
	if (messageType === "assistant-thinking") return markdown;
	markdown = normalizeMultilineLinks(markdown);
	if (isStreaming) return markdown;
	markdown = deCircled(markdown);
	// assistant 专用：黏行结构补齐（SWE-2 类模型缺陷）
	if (messageType === "assistant") markdown = rescueInlineStructure(markdown);
	return renderDiagrams(markdown, context);
}

export default function (pi: ExtensionAPI): void {
	// markdownTheme：行内 code 背景胶囊（OpenCode 视觉）。
	installMarkdownThemeEnhance(pi);
	// 代码块套框（Markdown.render 后处理，与 transformer 槽位无关）。
	installCodeBlockBox();
	// 注意：pi 每个扩展只有一个 markdownTransformer 槽位，多次注册会互相覆盖，
	// 所以剩下的转换合并为一次注册，内部按序链式执行。
	// 提示框和裸 URL 不接管：pi 的 marked 已自带裸 URL 链接化（带尾标点回退，
	// 且在链接文本内不再嵌套），提示框交给默认引用块风格。
	// messageTypes：除默认的 user/assistant/thinking，再跟上自定义消息与展开的 summary，
	// 免得圈数字、方言图在那两处变回原样（pi ≥1.5.x 支持 options 参数；旧版忽略第二参）。
	pi.registerMarkdownTransformer(
		(markdown, context) => {
			const { messageType, isStreaming = false } = context ?? {};
			// thinking 保持原文；普通回复即使流式中也先关闭跨行链接的空白点击区。
			if (messageType === "assistant-thinking") return markdown;
			markdown = normalizeMultilineLinks(markdown);
			if (isStreaming) return markdown;
			// 0. 圈数字转半角括号（Nerd Font 补丁字形缺陷规避）
			markdown = deCircled(markdown);
			// 0.1 键帽/dingbat 数字转半角括号（缺 emoji 字体时方框规避）
			markdown = deKeycap(markdown);
			// 0.5 数学环境补齐：\begin{equation|align|aligned} → $$ 块，user 与
			// assistant 通用（原生 block tokenizer 的唯一缺口）；定界符形式其余
			// 全部透传原生。仅 user 消息再走紧凑单段兜底（c7074c5 回归保护）。
			markdown = rewriteDisplayEnvironments(markdown);
			if (messageType === "user") markdown = renderUserMath(markdown);
			// 0.6 黏行结构补齐（assistant 专用；SWE-2 类模型常把 ##/表格/```
			// 写进同一物理行，marked 按规则不识别。只在 assistant 完成态跑。
			if (messageType === "assistant") markdown = rescueInlineStructure(markdown);
			// 1. Mermaid 方言渲染
			return renderDiagrams(markdown, context);
		},
		{ messageTypes: ["user", "assistant", "assistant-thinking", "custom", "summary"] },
	);
}

// grok-mermaid 渲染结果缓存：resize/restored 重绘会重复转换，按源码缓存 art。
// ponytail: 固定上限 50 条，防长期会话膨胀；超出后清空重来。
const ART_CACHE = new Map<string, ReturnType<typeof renderMermaid>>();
const ART_CACHE_MAX = 50;

/** 获取/计算 mermaid art（带缓存）。 */
function getArt(src: string): ReturnType<typeof renderMermaid> | null {
	const cached = ART_CACHE.get(src);
	if (cached) {
		// LRU：命中提到最末，避免常用图被抖动淘汰。
		ART_CACHE.delete(src);
		ART_CACHE.set(src, cached);
		return cached;
	}
	let art = null;
	try {
		art = renderMermaid(src);
	} catch {
		art = null;
	}
	// 满则淘汰最旧一条（原全清会导致抖动时反复重算）。
	if (ART_CACHE.size >= ART_CACHE_MAX) {
		const oldest = ART_CACHE.keys().next().value;
		if (oldest !== undefined) ART_CACHE.delete(oldest);
	}
	if (art) ART_CACHE.set(src, art);
	return art;
}

/** Mermaid 方言代码块 → ASCII 图（流式跳过）。 */
function renderDiagrams(
	markdown: string,
	context?: { isStreaming?: boolean; availableWidth?: number },
): string {
	const { isStreaming = false, availableWidth } = context ?? {};
	if (isStreaming) return markdown;
	const lines = markdown.split("\n");
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const fence = line.match(DIAGRAM_FENCE);
		if (fence) {
			const collected = collectFence(lines, i);
			if (collected) {
				const { diagram, next } = collected;
				// grok-mermaid 需要源码自带类型头：fence 名当类型头补上；正文已带头就别再补，
				// 重复头会解析失败退成源码框，或者把类型头画成一个节点
				const src = diagramKind(diagram) ? diagram : `${fence[2]}\n${diagram}`;
				const art = getArt(src);
				const width = availableWidth ?? 80;
				if (art && art.width <= width) {
					// 图行用硬换行（行尾两空格）连接，防止 Markdown 软换行合并行
					out.push(art.plain.map(codeSpan).join("  \n"));
				} else {
					out.push(framedSource(src, width));
				}
				i = next;
				continue;
			}
			// 未闭合：保持原文
		}
		out.push(line);
		i++;
	}
	return out.join("\n");
}
