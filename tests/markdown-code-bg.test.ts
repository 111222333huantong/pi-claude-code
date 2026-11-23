import assert from "node:assert/strict";
import { test } from "node:test";
import { Markdown } from "@earendil-works/pi-tui";

// 模拟 theme.bg("selectedBg", text)：包 ANSI bg
const mockTheme = {
	heading: (t: string) => t,
	link: (t: string) => t,
	linkUrl: (t: string) => t,
	code: (t: string) => `\x1b[36m${t}\x1b[39m`,
	codeBlock: (t: string) => t,
	codeBlockBorder: (t: string) => t,
	quote: (t: string) => t,
	quoteBorder: (t: string) => t,
	hr: (t: string) => t,
	listBullet: (t: string) => t,
	bold: (t: string) => `\x1b[1m${t}\x1b[22m`,
	italic: (t: string) => t,
	strikethrough: (t: string) => t,
	underline: (t: string) => t,
};

// 模拟 patch 后的 render：进函数前包 code，出函数还原
const CODE_BG_PATCHED = Symbol.for("pi-claude-code:markdown-code-bg");
const BG = (t: string) => `\x1b[44m${t}\x1b[49m`;

function patchedRender(md: Markdown, width: number): string[] {
	const themeObj = (md as any).theme as Record<symbol, unknown> & typeof mockTheme;
	const inner = themeObj?.code;
	const canEnhance = typeof inner === "function" && !themeObj?.[CODE_BG_PATCHED];
	if (!canEnhance) return md.render(width);
	try {
		themeObj[CODE_BG_PATCHED] = true;
		themeObj.code = (t: string) => BG(inner(t));
	} catch {
		return md.render(width);
	}
	try {
		return md.render(width);
	} finally {
		themeObj.code = inner;
		delete themeObj[CODE_BG_PATCHED];
	}
}

test("inline code 加 bg", () => {
	const md = new Markdown("hello `foo` world", 0, 0, mockTheme);
	const out = patchedRender(md, 80).join("\n");
	// bg ANSI 应该存在
	assert.match(out, /\x1b\[44m/);
	// code 的 fg 也在
	assert.match(out, /\x1b\[36m/);
});

test("theme 还原但渲染结果保留 bg（cache 语义正确）", () => {
	const md = new Markdown("hello `foo`", 0, 0, mockTheme);
	patchedRender(md, 80);
	const themeObj = (md as any).theme as typeof mockTheme & Record<symbol, unknown>;
	// theme.code 已还原（patched 状态清理）
	assert.equal(themeObj[CODE_BG_PATCHED], undefined);
	// 但渲染输出里 bg 依然生效——这正是我们要的：渲染结果保留背景
	const out = md.render(80).join("\n");
	assert.match(out, /\x1b\[44m/);
});
