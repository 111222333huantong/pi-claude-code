/**
 * /ccstyle 配置面板 UI。
 *
 * 渲染副作用（applyStyleMode / refreshCurrentTranscript）由 renderer 经
 * CcstylePanelHooks 注入，避免 config → renderer 循环依赖。
 */
import { getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import {
	Input,
	matchesKey,
	SettingsList,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type { CompactThinkingController } from "../feature/compact-thinking.ts";
import {
	applyCustomFooter,
	clearCustomFooter,
	getFooterStatusSnapshot,
	refreshFooterGitStats,
} from "../feature/shell/footer.ts";
import {
	FOOTER_CURRENCY_PRESETS,
	presetFooterCurrencyRate,
} from "../feature/shell/footer-currency.ts";
import {
	type FooterChipLayout,
	footerChipDescription,
	footerLineOfKey,
	formatFooterChipSummary,
	orderedFooterKeys,
	reorderFooterKey,
	resolveFooterChipLayout,
	shiftFooterKeyLine,
	toggleFooterKeyHidden,
} from "../feature/shell/footer-layout.ts";
import { applyPromptEditor, clearPromptEditor } from "../feature/shell/prompt-editor.ts";
import { createQuietStartupFile } from "../feature/shell/quiet-startup.ts";
import { applyStartupHeader, clearStartupHeader } from "../feature/shell/startup-header.ts";
import { readStatuslineConfig, writeStatuslineConfig } from "../feature/statusline/config.ts";
import type { ToolGroupingHooks } from "../renderer/tool/grouping.ts";
import { capitalizeKey, expandShortcutText, selectCancelShortcutText } from "../utils/key-hints.ts";
import { setInjectedKeybindings } from "../utils/keybindings.ts";
import {
	COMPLETED_THINKING_PREVIEW_LINES_VALUES,
	COMPLETION_BELL_AFTER_SEC_VALUES,
	type CompactStyleMode,
	type Config,
	config,
	DEFAULT_CONFIG,
	DIFF_COLLAPSED_LINES_VALUES,
	DIFF_INDICATOR_MODES,
	DIFF_PALETTE_MODES,
	DIFF_SPLIT_MIN_WIDTH_VALUES,
	DIFF_VIEW_MODES,
	type DiffIndicatorMode,
	type DiffPaletteMode,
	type DiffViewMode,
	EXPANDED_INPUT_MAX_LINES_VALUES,
	EXPANDED_OUTPUT_MAX_LINES_VALUES,
	EXPANDED_PREVIEW_MAX_LINES_VALUES,
	FOOTER_CONTEXT_LIMITS,
	FOOTER_GIT_STATS_MODES,
	FOOTER_TOKEN_RATE_MODES,
	type FooterContextLimit,
	type FooterGitStatsMode,
	type FooterTokenRateMode,
	formatExcludeRenderers,
	getCompactThinkingConfig,
	isExcludedRenderer,
	LIVE_TOOL_PREVIEW_LINES_VALUES,
	MAX_STARTUP_SLOGAN_LENGTH,
	mergeExcludeRendererCandidates,
	pickCompletedPreviewLines,
	pickDiffCollapsedPreviewLines,
	pickEditDiffCollapsedLines,
	pickPositiveInt,
	pickPositiveNumber,
	pickToolLabelClip,
	SCROLL_BUTTON_MODES,
	type ScrollButtonMode,
	STARTUP_SLOGAN_COLORS,
	STREAM_THROTTLE_MS_VALUES,
	THINKING_ANIMATION_INTERVAL_VALUES,
	THINKING_DOCUMENT_MAX_LINES_VALUES,
	THINKING_EXPANDED_MAX_LINES_VALUES,
	THINKING_PREVIEW_LINES_VALUES,
	THINKING_SUMMARY_LIMIT_VALUES,
	TOOL_LABEL_CLIP_VALUES,
	updateConfig,
	WRITE_DIFF_COLLAPSED_LINES_VALUES,
	withExcludeRendererToggle,
} from "./config.ts";

/** renderer 注入的渲染副作用，面板自身不触碰渲染状态。 */
export type CcstylePanelHooks = {
	applyStyleMode: (mode: CompactStyleMode, ctx: any, toolGrouping?: ToolGroupingHooks) => void;
	refreshCurrentTranscript: (ctx?: any, toolGrouping?: ToolGroupingHooks) => void;
};

function modeSettingDescription(mode: CompactStyleMode): string {
	if (mode === "compact") {
		return "One summary line per assistant round; edit/write reuse the same Diff preview settings as on.";
	}
	if (mode === "off") {
		return "Pi native tool rendering. Diff options in the Diff tab still apply independently.";
	}
	return "Claude Code style with rich edit/write diffs. Tune diff options in the Diff tab.";
}

function excludeRenderersDescription(names: readonly string[]): string {
	return names.length === 0
		? "No tools excluded. Enter to toggle common tools."
		: `Native renderer for: ${names.join(", ")}. Enter to toggle.`;
}

function customFooterDescription(enabled: boolean): string {
	if (!enabled) return "Pi native footer restored. Chip layout below still applies when turned on.";
	return "Custom status bar. Model, context, cache, rate, cost, cwd, git, and plugin chips share one layout.";
}

function footerTokenRateDescription(enabled: boolean): string {
	return enabled
		? "Output rate chip after the cache hit rate. Turn off to hide it."
		: "Output rate chip hidden.";
}

function footerTokenRateModeDescription(mode: FooterTokenRateMode): string {
	return mode === "live"
		? "Sliding 1s rate while generating (live). Tool waits are excluded. Falls back to the run average between chunks and after the prompt."
		: "Average over the whole user prompt (avg), including tool waits. Stays until the next prompt.";
}

function footerTokenRateTtftDescription(enabled: boolean): string {
	return enabled
		? "Append time to first token, e.g. (TTFT: 812ms) or (TTFT: 1.2s). Turn off to show the rate only."
		: "Time to first token hidden. The rate chip shows tok/s only.";
}

function footerSessionTokensDescription(enabled: boolean): string {
	return enabled
		? "Cumulative tokens used in this conversation, summed from the session's usage.totalTokens. Turn off to hide it."
		: "Conversation token total hidden.";
}

function footerContextLimitDescription(mode: FooterContextLimit): string {
	if (mode === "compaction")
		return "Context chip measures against Pi's auto-compaction point (window minus compaction.reserveTokens).";
	if (mode === "both")
		return "Context chip measures against the auto-compaction point and shows the full window in brackets.";
	return "Context chip measures against the full model context window (default).";
}

function footerGitStatsDescription(mode: FooterGitStatsMode): string {
	return mode === "branch"
		? "Net changes since the merge base, including uncommitted edits. Base: origin/HEAD, then local main/master. Untracked files excluded; unavailable stats hidden."
		: "Uncommitted net changes relative to HEAD (default). Includes staged and unstaged edits; excludes untracked files.";
}

function pluginChipsDescription(): string {
	return `Arrange footer chips: ${formatFooterChipSummary(config)}. Enter to edit.`;
}

function footerLayoutFromConfig(): FooterChipLayout {
	return {
		footerHiddenKeys: config.footerHiddenKeys,
		footerLine1Keys: config.footerLine1Keys,
		footerLine2Keys: config.footerLine2Keys,
		footerLine3Keys: config.footerLine3Keys,
	};
}

function persistFooterLayout(layout: FooterChipLayout): void {
	updateConfig({
		footerHiddenKeys: layout.footerHiddenKeys,
		footerLine1Keys: layout.footerLine1Keys,
		footerLine2Keys: layout.footerLine2Keys,
		footerLine3Keys: layout.footerLine3Keys,
	});
}

function footerChipItem(
	key: string,
	layout: FooterChipLayout,
	snapshot: ReadonlyMap<string, string>,
) {
	const line = footerLineOfKey(layout, key) ?? 2;
	const hidden = layout.footerHiddenKeys.includes(key);
	const live = snapshot.get(key)?.trim() ?? "";
	return {
		id: key,
		label: key,
		description: footerChipDescription(key, live),
		currentValue: hidden ? `line${line} · hidden` : `line${line}`,
	};
}

function buildFooterChipsSubmenu(
	onClose: () => void,
	onLiveChange: () => void,
): {
	render: (width: number) => readonly string[];
	invalidate: () => void;
	handleInput: (data: string) => void;
} {
	const snapshot = () => getFooterStatusSnapshot();
	const resolved = () => resolveFooterChipLayout(footerLayoutFromConfig(), [...snapshot().keys()]);
	const items: ReturnType<typeof footerChipItem>[] = [];
	const rebuildItems = (layout: FooterChipLayout, selectedKey?: string) => {
		const next = orderedFooterKeys(layout).map((key) => footerChipItem(key, layout, snapshot()));
		items.length = 0;
		items.push(...next);
		if (!selectedKey) return 0;
		const index = items.findIndex((item) => item.id === selectedKey);
		return index >= 0 ? index : 0;
	};
	rebuildItems(resolved());
	const list = new SettingsList(
		items,
		Math.min(8, Math.max(4, items.length)),
		getSettingsListTheme(),
		() => {},
		() => onClose(),
		{ enableSearch: false },
	);
	const listState = list as unknown as { selectedIndex: number; items: typeof items };

	const mutate = (transform: (layout: FooterChipLayout, key: string) => FooterChipLayout) => {
		const key = listState.items[listState.selectedIndex]?.id;
		if (!key) return;
		const next = transform(resolved(), key);
		persistFooterLayout(next);
		listState.selectedIndex = rebuildItems(
			resolveFooterChipLayout(next, [...snapshot().keys()]),
			key,
		);
		onLiveChange();
	};

	return {
		render: (width: number) => list.render(width),
		invalidate: () => list.invalidate(),
		handleInput: (data: string) => {
			if (matchesKey(data, "left")) {
				mutate((layout, key) => shiftFooterKeyLine(layout, key, -1));
				return;
			}
			if (matchesKey(data, "right")) {
				mutate((layout, key) => shiftFooterKeyLine(layout, key, 1));
				return;
			}
			if (data === "[") {
				mutate((layout, key) => reorderFooterKey(layout, key, -1));
				return;
			}
			if (data === "]") {
				mutate((layout, key) => reorderFooterKey(layout, key, 1));
				return;
			}
			if (data === " " || matchesKey(data, "space")) {
				mutate((layout, key) => toggleFooterKeyHidden(layout, key));
				return;
			}
			list.handleInput(data);
		},
	};
}

function diffViewModeDescription(mode: DiffViewMode): string {
	if (mode === "split") return "Force side-by-side diff when width allows; otherwise unified.";
	if (mode === "unified") return "Always render a single unified diff column.";
	return "Auto: split when terminal is wide enough, otherwise unified.";
}

function diffIndicatorDescription(mode: DiffIndicatorMode): string {
	if (mode === "classic") return "Classic +/- gutters on changed lines.";
	if (mode === "none") return "No change indicators; rely on color alone.";
	return "Vertical bar indicators on changed lines (default).";
}

function diffPaletteDescription(mode: DiffPaletteMode): string {
	if (mode === "claude")
		return "Fixed Claude red/green palette; removed lines skip syntax highlight.";
	return "Diff colors follow the active theme (default).";
}

/** 额外功能开关项：on/off 二值，描述随状态切换；切换后需重启生效。 */
function featureToggleSetting(
	id: string,
	label: string,
	onDescription: string,
	offDescription: string,
	current: boolean,
) {
	const setting = {
		id,
		label,
		description: current ? onDescription : offDescription,
		currentValue: current ? "on" : "off",
		values: ["on", "off"],
	};
	return {
		setting,
		apply(on: boolean): void {
			setting.currentValue = on ? "on" : "off";
			setting.description = on ? onDescription : offDescription;
		},
	};
}

function buildExcludeRenderersSubmenu(
	onClose: () => void,
	onLiveChange: () => void,
): {
	render: (width: number) => readonly string[];
	invalidate: () => void;
	handleInput: (data: string) => void;
} {
	// 候选与名单按大小写不敏感合并：存过 Agent 时不再多出一行 agent。
	const candidates = mergeExcludeRendererCandidates(config.excludeRenderers);
	const items = candidates.map((name) => ({
		id: name,
		label: name,
		description: `Use Pi native renderer for ${name} instead of Claude Code styling.`,
		currentValue: isExcludedRenderer(name, config.excludeRenderers) ? "exclude" : "style",
		values: ["style", "exclude"],
	}));
	const list = new SettingsList(
		items,
		Math.min(8, Math.max(4, items.length)),
		getSettingsListTheme(),
		(id: string, value: string) => {
			updateConfig({
				excludeRenderers: withExcludeRendererToggle(
					config.excludeRenderers,
					id,
					value === "exclude",
				),
			});
			onLiveChange();
		},
		() => onClose(),
		{ enableSearch: candidates.length > 8 },
	);
	return {
		render: (width: number) => [
			...list.render(width),
			"",
			// Extra hint: Esc returns to the Style section list.
			truncateToWidth("  Esc back to Style settings", width),
		],
		invalidate: () => list.invalidate(),
		handleInput: (data: string) => list.handleInput(data),
	};
}

function footerCurrencyRateLabel(rate: number | null): string {
	return rate === null ? "-" : String(rate);
}

/**
 * 手动输入子面板。accept 返回字符串则提交，undefined 取消，null 用 invalid 提示。
 */
function buildValueInputSubmenu(
	theme: any,
	options: {
		prompt: string;
		initial: string;
		hint: string;
		accept: (raw: string) => string | null | undefined;
		invalid?: (raw: string) => string;
	},
	closeSubmenu: (selected?: string) => void,
): {
	render: (width: number) => readonly string[];
	invalidate: () => void;
	handleInput: (data: string) => void;
} {
	const input = new Input();
	let error = "";
	input.setValue(options.initial);
	input.onSubmit = (value: string) => {
		const raw = value.trim();
		const next = options.accept(raw);
		if (next === undefined) {
			closeSubmenu();
			return;
		}
		if (next === null) {
			error = options.invalid?.(raw) ?? "Invalid value";
			return;
		}
		closeSubmenu(next);
	};
	input.onEscape = () => closeSubmenu();
	return {
		render: (width: number) => {
			const safe = Math.max(0, Math.floor(width));
			const lines = [
				theme.fg("dim", options.prompt),
				...input.render(safe),
				truncateToWidth(theme.fg("dim", options.hint), safe),
			];
			if (error !== "") lines.push(theme.fg("dim", `  ${error}`));
			return lines;
		},
		invalidate: () => {},
		handleInput: (data: string) => input.handleInput(data),
	};
}

/** 数值项：预填当前值，空输入取消，非法输入留下错误；allowFollow 时额外接受 follow。 */
function buildNumberInputSubmenu(
	theme: any,
	setting: { label: string; currentValue: string },
	closeSubmenu: (selected?: string) => void,
	allowAuto = false,
	allowFollow = false,
) {
	return buildValueInputSubmenu(
		theme,
		{
			prompt: `  ${setting.label} — custom value:`,
			initial: setting.currentValue,
			hint: allowFollow
				? "  Enter to apply · Esc to go back · follow = Preview lines"
				: "  Enter to apply · Esc to go back",
			accept: (raw) =>
				raw === ""
					? undefined
					: (allowAuto && raw === "auto") || (allowFollow && raw === "follow")
						? raw
						: Number.isFinite(Number(raw))
							? raw
							: null,
			invalid: (raw) => `Invalid ${allowAuto || allowFollow ? "value" : "number"}: "${raw}"`,
		},
		closeSubmenu,
	);
}

/** Section tabs for /ccstyle — matches Zentui-style "A / B / C" headers. */
type CcstyleSection = {
	id:
		| "essentials"
		| "advanced-style"
		| "advanced-features"
		| "advanced-ui"
		| "advanced-diff"
		| "advanced-thinking"
		| "advanced-footer";
	label: string;
	items: any[];
};

/**
 * /ccstyle 面板显式白名单（9 Essentials + 11 常用高级项）。
 * 其余键仍读值生效，但只在 docs/CONFIG.md 里出现。
 */
export const PANEL_VISIBLE_KEYS: ReadonlySet<string> = new Set([
	// Essentials
	"mode",
	"stickyUserMessage",
	"liveToolPreview",
	"showStartupHeader",
	"diffViewMode",
	"diffIndicatorMode",
	"thinkingLiveSummary",
	"footerNerdIcons",
	"footerContextLimit",
	// Advanced
	"excludeRenderers",
	"enableStatusline",
	"scrollButtonMode",
	"startupSlogan",
	"startupSloganColor",
	"completionBellAfterSec",
	"editDiffCollapsedLines",
	"diffSplitMinWidth",
	"showRawThinking",
	"footerCurrency",
	"footerCurrencyRate",
]);

function isForwardTabKey(data: string): boolean {
	return data === "\t" || matchesKey(data, "tab");
}

function isBackTabKey(data: string): boolean {
	// CSI Z is the common terminal encoding for Shift+Tab.
	return data === "\x1b[Z" || matchesKey(data, "shift+tab");
}

function renderPanelRule(theme: any, width: number): string {
	return theme.fg("dim", "─".repeat(Math.max(0, width)));
}

function renderSectionTabBar(
	theme: any,
	sections: readonly { label: string }[],
	activeIndex: number,
	width: number,
	rightText = "",
): string {
	const pieces: string[] = ["  "];
	for (let i = 0; i < sections.length; i++) {
		if (i > 0) pieces.push(theme.fg("dim", " · "));
		const label = sections[i]?.label ?? "";
		pieces.push(
			i === activeIndex
				? theme.fg("accent", typeof theme.bold === "function" ? theme.bold(label) : label)
				: theme.fg("dim", label),
		);
	}
	let line = pieces.join("");
	if (rightText) {
		const right = theme.fg("dim", rightText);
		// 右侧留 2 列边距，和值列右边缘对齐。
		const gap = width - 2 - visibleWidth(line) - visibleWidth(right);
		if (gap > 2) line += " ".repeat(gap) + right;
	}
	return truncateToWidth(line, Math.max(0, width));
}

export async function showCcstylePanel(
	ctx: any,
	hooks: CcstylePanelHooks,
	toolGrouping?: ToolGroupingHooks,
	compactThinking?: CompactThinkingController,
): Promise<void> {
	if (ctx?.mode !== "tui" || !ctx?.hasUI || typeof ctx.ui?.custom !== "function") {
		ctx.ui?.notify?.("/ccstyle requires TUI mode", "warning");
		return;
	}

	// 面板是一次提问：告诉宿主 pi 在等用户输入（OSC 7501）。
	const blocked = { blocked: { kind: "question", message: "Adjusting ccstyle settings" } };
	await ctx.ui.custom((tui: any, theme: any, keys: any, done: () => void) => {
		setInjectedKeybindings(keys);
		const modeSetting = {
			id: "mode",
			label: "Mode",
			description: modeSettingDescription(config.mode),
			currentValue: config.mode,
			values: ["on", "compact", "off"],
		};
		// Tracks whether a nested submenu is open so Tab switches sections
		// only at the top level (mirrors Zentui settings: Tab = switch sections).
		let nestedSubmenuOpen = false;
		let nestedHint = "";
		const excludeSetting = {
			id: "excludeRenderers",
			label: "Exclude tools",
			description: excludeRenderersDescription(config.excludeRenderers),
			currentValue: formatExcludeRenderers(config.excludeRenderers),
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) => {
				nestedSubmenuOpen = true;
				nestedHint = "  Enter/Space to toggle · Esc back to Style";
				return buildExcludeRenderersSubmenu(
					() => {
						nestedSubmenuOpen = false;
						nestedHint = "";
						excludeSetting.currentValue = formatExcludeRenderers(config.excludeRenderers);
						excludeSetting.description = excludeRenderersDescription(config.excludeRenderers);
						closeSubmenu();
					},
					() => {
						excludeSetting.currentValue = formatExcludeRenderers(config.excludeRenderers);
						excludeSetting.description = excludeRenderersDescription(config.excludeRenderers);
						hooks.refreshCurrentTranscript(ctx);
					},
				);
			},
		};
		const toolLabelClipSetting = {
			id: "toolLabelClip",
			label: "Tool label clip",
			description:
				"Max characters for path/command/name in single and grouped tool summaries; 0 fits available width. Enter to type a custom value.",
			currentValue: String(config.toolLabelClip),
			values: [...TOOL_LABEL_CLIP_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, toolLabelClipSetting, closeSubmenu),
		};
		const diffViewSetting = {
			id: "diffViewMode",
			label: "Diff layout",
			description: diffViewModeDescription(config.diffViewMode),
			currentValue: config.diffViewMode,
			values: [...DIFF_VIEW_MODES],
		};
		const diffIndicatorSetting = {
			id: "diffIndicatorMode",
			label: "Diff indicator",
			description: diffIndicatorDescription(config.diffIndicatorMode),
			currentValue: config.diffIndicatorMode,
			values: [...DIFF_INDICATOR_MODES],
		};
		const diffPaletteSetting = {
			id: "diffPalette",
			label: "Diff palette",
			description: diffPaletteDescription(config.diffPalette),
			currentValue: config.diffPalette,
			values: [...DIFF_PALETTE_MODES],
		};
		const diffSplitSetting = {
			id: "diffSplitMinWidth",
			label: "Split min width",
			description:
				"Minimum terminal width before auto/split layout uses side-by-side columns. Enter to type a custom value.",
			currentValue: String(config.diffSplitMinWidth),
			values: [...DIFF_SPLIT_MIN_WIDTH_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, diffSplitSetting, closeSubmenu),
		};
		const diffCollapsedSetting = {
			id: "editDiffCollapsedLines",
			label: "Edit collapsed lines",
			description: `Auto shows small diffs in full and collapses large ones to a summary. A number caps the body at that many lines (${expandShortcutText()} / click to expand). 0 hides the body; Collapsed preview still shows a few lines.`,
			currentValue: String(config.editDiffCollapsedLines),
			values: [...DIFF_COLLAPSED_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, diffCollapsedSetting, closeSubmenu, true),
		};
		const writeDiffCollapsedSetting = {
			id: "writeDiffCollapsedLines",
			label: "Write collapsed lines",
			description:
				"Write-only collapsed body lines. 0 shows the change summary + Collapsed preview. Enter to type a custom value.",
			currentValue: String(config.writeDiffCollapsedLines),
			values: [...WRITE_DIFF_COLLAPSED_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, writeDiffCollapsedSetting, closeSubmenu),
		};
		const diffCollapsedPreviewSetting = {
			id: "diffCollapsedPreviewLines",
			label: "Collapsed preview",
			description:
				"Lines shown under a collapsed diff. Auto = up to 3 for pure additions/removals, up to 5 when the block has both sides. 0 = summary only.",
			currentValue: String(config.diffCollapsedPreviewLines),
			values: ["auto", "0", "1", "2", "3", "5"],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, diffCollapsedPreviewSetting, closeSubmenu, true),
		};
		const diffWordWrapSetting = {
			id: "diffWordWrap",
			label: "Diff word wrap",
			description: config.diffWordWrap
				? "Long diff lines wrap within the panel width."
				: "Long diff lines are truncated to the panel width.",
			currentValue: config.diffWordWrap ? "on" : "off",
			values: ["on", "off"],
		};
		const expandedInputSetting = {
			id: "expandedInputMaxLines",
			label: "Expanded input lines",
			description:
				"Max Input section lines in an expanded tool card. Overflow shows click to show more. Default 5.",
			currentValue: String(config.expandedInputMaxLines),
			values: [...EXPANDED_INPUT_MAX_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, expandedInputSetting, closeSubmenu),
		};
		const expandedOutputSetting = {
			id: "expandedOutputMaxLines",
			label: "Expanded output lines",
			description:
				"Max Output section lines in an expanded tool card. Overflow shows click to show more. Default 10.",
			currentValue: String(config.expandedOutputMaxLines),
			values: [...EXPANDED_OUTPUT_MAX_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, expandedOutputSetting, closeSubmenu),
		};
		const expandedMaxSetting = {
			id: "expandedPreviewMaxLines",
			label: "Expanded max lines",
			description: "Max TaskList body lines when expanded. Expanded diffs show every line.",
			currentValue: String(config.expandedPreviewMaxLines),
			values: [...EXPANDED_PREVIEW_MAX_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, expandedMaxSetting, closeSubmenu),
		};
		const thinkingTitleSetting = {
			id: "useSummaryTitlesAsThinkingTitle",
			label: "Summary title",
			description: "Use the latest provider summary as the active thinking title.",
			currentValue: config.useSummaryTitlesAsThinkingTitle ? "on" : "off",
			values: ["on", "off"],
		};
		const thinkingPreviewSetting = {
			id: "previewLines",
			label: "Preview lines",
			description:
				"Raw preview lines when the summary stream is off (blank lines skipped); 0 hides the body.",

			currentValue: String(config.previewLines),
			values: [...THINKING_PREVIEW_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, thinkingPreviewSetting, closeSubmenu),
		};
		const completedThinkingPreviewSetting = {
			id: "completedPreviewLines",
			label: "Completed preview",
			description:
				"Thinking preview lines once the run finishes; follow = same as Preview lines. Enter to type a custom value or follow.",
			currentValue:
				config.completedPreviewLines === null ? "follow" : String(config.completedPreviewLines),
			values: [...COMPLETED_THINKING_PREVIEW_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, completedThinkingPreviewSetting, closeSubmenu, false, true),
		};
		const thinkingAnimationSetting = {
			id: "animationIntervalMs",
			label: "Animation interval ms",
			description: "Streaming refresh interval: duration tick and compact summary sweep.",
			currentValue: String(config.animationIntervalMs),
			values: [...THINKING_ANIMATION_INTERVAL_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, thinkingAnimationSetting, closeSubmenu),
		};
		const thinkingExpandedSetting = {
			id: "thinkingExpandedMaxLines",
			label: "Expanded max lines",
			description:
				"Expanded thinking shows this many tail lines first; expand again for the full body.",
			currentValue: String(config.thinkingExpandedMaxLines),
			values: [...THINKING_EXPANDED_MAX_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, thinkingExpandedSetting, closeSubmenu),
		};
		const thinkingLiveSummarySetting = {
			id: "thinkingLiveSummary",
			label: "Thinking document",
			description:
				"One-line thinking status with a single latest line; expanding shows the full reasoning document. Off restores the legacy raw preview.",
			currentValue: config.thinkingLiveSummary ? "on" : "off",
			values: ["on", "off"],
		};
		const thinkingSummaryLimitSetting = {
			id: "thinkingSummaryLimit",
			label: "Collapsed body lines",
			description:
				"Number of latest body lines kept under the collapsed thinking status. 0 = header only (OpenCode-style); default 0.",
			currentValue: String(config.thinkingSummaryLimit),
			values: [...THINKING_SUMMARY_LIMIT_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, thinkingSummaryLimitSetting, closeSubmenu),
		};
		const thinkingDocumentMaxLinesSetting = {
			id: "thinkingDocumentMaxLines",
			label: "Document max lines",
			description:
				"Expanded thinking keeps this many tail lines. 0 shows the full reasoning document (default).",
			currentValue: String(config.thinkingDocumentMaxLines),
			values: [...THINKING_DOCUMENT_MAX_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, thinkingDocumentMaxLinesSetting, closeSubmenu),
		};
		const showRawThinkingSetting = {
			id: "showRawThinking",
			label: "Show raw thinking",
			description:
				"Kept for backward compatibility. Document mode always shows the full reasoning; legacy raw preview already shows raw text.",
			currentValue: config.showRawThinking ? "on" : "off",
			values: ["on", "off"],
		};
		const startupHeaderSetting = {
			id: "showStartupHeader",
			label: "Startup header",
			description: config.showStartupHeader
				? "Show the custom startup header (mascot + tips + Loaded) on new sessions."
				: "Use Pi's native startup header instead.",
			currentValue: config.showStartupHeader ? "on" : "off",
			values: ["on", "off"],
		};
		const startupAnimationSetting = {
			id: "startupAnimation",
			label: "Header animation",
			description: config.startupAnimation
				? "Play the π mascot build-up once per process."
				: "Always show the settled mascot frame (also skips replay on /reload).",
			currentValue: config.startupAnimation ? "on" : "off",
			values: ["on", "off"],
		};
		const quietStartupSetting = {
			id: "quietStartup",
			label: "Quiet startup",
			description: config.quietStartup
				? "Hide Pi's native startup resource listing (header Loaded panel covers it). Next session applies."
				: "Keep Pi's native startup resource listing.",
			currentValue: config.quietStartup ? "on" : "off",
			values: ["on", "off"],
		};
		const sloganDescription = (): string =>
			config.startupSlogan
				? `Header slogan below cwd, in its own color (${config.startupSloganColor}). Empty to hide.`
				: "No header slogan. Set text to show a one-liner below cwd in its own color.";
		const sloganSetting = {
			id: "startupSlogan",
			label: "Header slogan",
			description: sloganDescription(),
			currentValue: config.startupSlogan || "(off)",
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) => {
				nestedSubmenuOpen = true;
				nestedHint = "  Enter to apply · Esc back to UI";
				return buildValueInputSubmenu(
					theme,
					{
						prompt: "  Header slogan — one line (empty hides):",
						initial: config.startupSlogan,
						hint: "  Enter to apply · Esc to go back",
						accept: (raw) =>
							raw.length > MAX_STARTUP_SLOGAN_LENGTH ? null : (raw as string | undefined),
						invalid: (raw) => `Too long (${raw.length}/${MAX_STARTUP_SLOGAN_LENGTH}).`,
					},
					(selected) => {
						nestedSubmenuOpen = false;
						nestedHint = "";
						closeSubmenu(selected);
					},
				);
			},
		};
		const sloganColorSetting = {
			id: "startupSloganColor",
			label: "Slogan color",
			description: `Theme slot for the header slogan (default accent, independent of body text).`,
			currentValue: config.startupSloganColor,
			values: [...STARTUP_SLOGAN_COLORS],
		};
		const stickyUserMessageSetting = {
			id: "stickyUserMessage",
			label: "Sticky user message",
			description: config.stickyUserMessage
				? "Fullscreen: pin a user message's first line once it scrolls off the top edge, until the next one takes over."
				: "User messages scroll normally.",
			currentValue: config.stickyUserMessage ? "on" : "off",
			values: ["on", "off"],
		};
		const cleanCopySetting = {
			id: "cleanCopy",
			label: "Clean copy",
			description: config.cleanCopy
				? "Fullscreen selection copy drops tool tree guides, code-box borders and expand hints."
				: "Fullscreen selection copy keeps rendered guides and hints.",
			currentValue: config.cleanCopy ? "on" : "off",
			values: ["on", "off"],
		};
		const completionBellSetting = {
			id: "completionBellAfterSec",
			label: "Completion bell",
			description:
				"Ring the terminal bell when a turn takes longer than N seconds. 0 disables. Enter to type a custom value.",
			currentValue: String(config.completionBellAfterSec),
			values: [...COMPLETION_BELL_AFTER_SEC_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, completionBellSetting, closeSubmenu),
		};
		const livePreviewLinesSetting = {
			id: "liveToolPreviewLines",
			label: "Live preview lines",
			description: "Bash tail preview rows while running and after settle.",
			currentValue: String(config.liveToolPreviewLines),
			values: [...LIVE_TOOL_PREVIEW_LINES_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, livePreviewLinesSetting, closeSubmenu),
		};
		const streamThrottleSetting = {
			id: "streamThrottleMs",
			label: "Stream throttle",
			description:
				"Merge streaming assistant redraws to one frame per N ms. 0 redraws every token (higher CPU on long answers).",
			currentValue: String(config.streamThrottleMs),
			values: [...STREAM_THROTTLE_MS_VALUES],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) =>
				buildNumberInputSubmenu(theme, streamThrottleSetting, closeSubmenu),
		};
		const scrollButtonSetting = {
			id: "scrollButtonMode",
			label: "Scroll button mode",
			description:
				config.scrollButtonMode === "dock"
					? "Fullscreen: show the extension's compact Jump to latest row."
					: "Fullscreen: use Pi's native floating Jump to latest overlay.",
			currentValue: config.scrollButtonMode,
			values: [...SCROLL_BUTTON_MODES],
		};

		// 额外功能开关：注册于扩展加载期，切换后需重启（/reload）生效。
		const sessionReferenceToggle = featureToggleSetting(
			"enableSessionReference",
			"Session reference",
			"@ session mentions search & inject referenced session context. Next restart applies.",
			"Session reference disabled.",
			config.enableSessionReference,
		);
		const subagentAutocompleteToggle = featureToggleSetting(
			"enableSubagentAutocomplete",
			"Subagent autocomplete",
			"@subagent:[name] mentions suggest agents and inject delegation instructions. Next restart applies.",
			"Subagent autocomplete disabled.",
			config.enableSubagentAutocomplete,
		);
		const contextCommandToggle = featureToggleSetting(
			"enableContextCommand",
			"Context usage",
			"/context shows context-window distribution with previews. Next restart applies.",
			"Context command disabled.",
			config.enableContextCommand,
		);
		const agentSummaryToggle = featureToggleSetting(
			"enableAgentSummary",
			"Agent summary",
			"Append per-round tool stats after each agent turn. Next restart applies.",
			"Agent summary disabled.",
			config.enableAgentSummary,
		);
		const workingMessageToggle = featureToggleSetting(
			"enableWorkingMessage",
			"Working message",
			"Extend Working... footer with token count and elapsed time. Next restart applies.",
			"Native Working... footer only.",
			config.enableWorkingMessage,
		);
		const aliasesToggle = featureToggleSetting(
			"enableAliases",
			"Aliases",
			"/clear and /exit aliases enabled. Next restart applies.",
			"Aliases disabled.",
			config.enableAliases,
		);
		const escSteerToggle = featureToggleSetting(
			"enableEscSteer",
			"Esc steer",
			"Empty-draft Esc aborts the run and auto-continues queued input. Next restart applies.",
			"Esc steer disabled, native Esc behavior only.",
			config.enableEscSteer,
		);
		const doubleEscClearToggle = featureToggleSetting(
			"enableDoubleEscClear",
			"Double-Esc clear",
			"Double Esc within 2s clears a non-empty draft. Next restart applies.",
			"Double-Esc clear disabled.",
			config.enableDoubleEscClear,
		);
		const livePreviewToggle = featureToggleSetting(
			"liveToolPreview",
			"Live bash preview",
			"Show bash output tail while running and after settle. Next restart applies.",
			"Live bash preview disabled, Pending-only.",
			config.liveToolPreview,
		);
		const compactionProgressToggle = featureToggleSetting(
			"enableCompactionProgress",
			"Compaction progress",
			"Progress bar, elapsed time and output tokens on the compacting status line. Next restart applies.",
			"Native compacting status line only.",
			config.enableCompactionProgress,
		);
		const statuslineToggle = featureToggleSetting(
			"enableStatusline",
			"Statusline",
			"Two-line footer: model/ctx/cost/mcp/ext + cwd/git. Own statusline.json. Next restart applies.",
			"Statusline disabled, Pi native footer only.",
			readStatuslineConfig().enabled,
		);
		const footerCurrencySetting = {
			id: "footerCurrency",
			label: "Cost currency",
			description:
				"ISO code for the status-bar cost. Switching currency fills its preset rate. USD clears the rate.",
			currentValue: config.footerCurrency,
			values: [...FOOTER_CURRENCY_PRESETS],
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) => {
				nestedSubmenuOpen = true;
				nestedHint = "  Enter to apply · Esc back to Footer";
				return buildValueInputSubmenu(
					theme,
					{
						prompt: "  Cost currency — ISO code:",
						initial: footerCurrencySetting.currentValue,
						hint: "  Enter to apply · Esc to go back",
						accept: (raw) => (raw === "" ? undefined : raw),
					},
					(selected) => {
						nestedSubmenuOpen = false;
						nestedHint = "";
						closeSubmenu(selected);
					},
				);
			},
		};
		const footerCurrencyRateSetting = {
			id: "footerCurrencyRate",
			label: "Cost rate",
			description:
				"Display units per 1 USD of cost. Switching currency replaces this. Empty keeps the number and only changes the symbol.",
			currentValue: footerCurrencyRateLabel(config.footerCurrencyRate),
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) => {
				nestedSubmenuOpen = true;
				nestedHint = "  Enter to apply · empty clears · Esc back to Footer";
				return buildValueInputSubmenu(
					theme,
					{
						prompt: "  Cost rate — display units per 1 cost unit:",
						initial:
							footerCurrencyRateSetting.currentValue === "-"
								? ""
								: footerCurrencyRateSetting.currentValue,
						hint: "  Enter to apply · empty clears conversion · Esc to go back",
						accept: (raw) => {
							if (raw === "" || raw === "-") return "-";
							const n = Number(raw);
							return Number.isFinite(n) && n > 0 ? raw : null;
						},
						invalid: () => "Rate must be a positive number",
					},
					(selected) => {
						nestedSubmenuOpen = false;
						nestedHint = "";
						closeSubmenu(selected);
					},
				);
			},
		};
		const footerNerdIconsSetting = {
			id: "footerNerdIcons",
			label: "Nerd Font icons",
			description: config.footerNerdIcons
				? "Git, cache and token chips use Nerd Font glyphs. Turn off for plain text."
				: "Git, cache and token chips use plain text. No Nerd Font required.",
			currentValue: config.footerNerdIcons ? "on" : "off",
			values: ["on", "off"],
		};
		const editorPrefixSetting = {
			id: "enableEditorPrefix",
			label: "Editor prefix",
			description: config.enableEditorPrefix
				? "Show ❯ before the input line; color follows thinking level / bash mode."
				: "Plain input line, no ❯ glyph.",
			currentValue: config.enableEditorPrefix ? "on" : "off",
			values: ["on", "off"],
		};
		const customFooterSetting = {
			id: "enableCustomFooter",
			label: "Status bar",
			description: customFooterDescription(config.enableCustomFooter),
			currentValue: config.enableCustomFooter ? "on" : "off",
			values: ["on", "off"],
		};
		const footerGitStatsSetting = {
			id: "footerGitStatsMode",
			label: "Git changes",
			description: footerGitStatsDescription(config.footerGitStatsMode),
			currentValue: config.footerGitStatsMode,
			values: FOOTER_GIT_STATS_MODES,
		};
		const footerContextLimitSetting = {
			id: "footerContextLimit",
			label: "Context limit",
			description: footerContextLimitDescription(config.footerContextLimit),
			currentValue: config.footerContextLimit,
			values: FOOTER_CONTEXT_LIMITS,
		};
		const footerTokenRateSetting = {
			id: "footerTokenRate",
			label: "Token rate",
			description: footerTokenRateDescription(config.footerTokenRate),
			currentValue: config.footerTokenRate ? "on" : "off",
			values: ["on", "off"],
		};
		const footerTokenRateModeSetting = {
			id: "footerTokenRateMode",
			label: "Token rate mode",
			description: footerTokenRateModeDescription(config.footerTokenRateMode),
			currentValue: config.footerTokenRateMode,
			values: FOOTER_TOKEN_RATE_MODES,
		};
		const footerTokenRateTtftSetting = {
			id: "footerTokenRateTtft",
			label: "Token rate TTFT",
			description: footerTokenRateTtftDescription(config.footerTokenRateTtft),
			currentValue: config.footerTokenRateTtft ? "on" : "off",
			values: ["on", "off"],
		};
		const footerSessionTokensSetting = {
			id: "footerSessionTokens",
			label: "Conversation tokens",
			description: footerSessionTokensDescription(config.footerSessionTokens),
			currentValue: config.footerSessionTokens ? "on" : "off",
			values: ["on", "off"],
		};
		const pluginChipsSetting = {
			id: "footerPluginChips",
			label: "Footer chips",
			description: pluginChipsDescription(),
			currentValue: formatFooterChipSummary(config),
			submenu: (_current: string, closeSubmenu: (selected?: string) => void) => {
				nestedSubmenuOpen = true;
				nestedHint = "  ←→ line · [ ] reorder · Space hide · Esc back to Footer";
				return buildFooterChipsSubmenu(
					() => {
						nestedSubmenuOpen = false;
						nestedHint = "";
						pluginChipsSetting.currentValue = formatFooterChipSummary(config);
						pluginChipsSetting.description = pluginChipsDescription();
						closeSubmenu();
					},
					() => {
						pluginChipsSetting.currentValue = formatFooterChipSummary(config);
						pluginChipsSetting.description = pluginChipsDescription();
					},
				);
			},
		};
		const featureToggles: Record<string, { apply: (on: boolean) => void }> = {
			enableSessionReference: sessionReferenceToggle,
			enableSubagentAutocomplete: subagentAutocompleteToggle,
			enableContextCommand: contextCommandToggle,
			enableAgentSummary: agentSummaryToggle,
			enableWorkingMessage: workingMessageToggle,
			enableAliases: aliasesToggle,
			enableEscSteer: escSteerToggle,
			enableDoubleEscClear: doubleEscClearToggle,
			liveToolPreview: livePreviewToggle,
			enableCompactionProgress: compactionProgressToggle,
		};

		const onSettingChange = (id: string, value: string) => {
			// 状态栏走独立 statusline.json，不进主配置。
			if (id === "enableStatusline") {
				writeStatuslineConfig({ enabled: value === "on" });
				statuslineToggle.apply(value === "on");
				ctx.ui.notify(`Updated enableStatusline: ${value} (next restart)`, "info");
				return;
			}
			if (id === "enableCustomFooter") {
				const enabled = value === "on";
				updateConfig({ enableCustomFooter: enabled });
				customFooterSetting.currentValue = enabled ? "on" : "off";
				customFooterSetting.description = customFooterDescription(enabled);
				if (enabled) applyCustomFooter(ctx);
				else clearCustomFooter(ctx);
				if (enabled && readStatuslineConfig().enabled) {
					ctx.ui.notify(
						"Custom footer overrides /statusline for this session. Run /statusline off or turn off Custom footer to make the choice permanent.",
						"warning",
					);
				} else {
					ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				}
				return;
			}
			if (id === "footerCurrency") {
				updateConfig({
					footerCurrency: value,
					footerCurrencyRate: presetFooterCurrencyRate(value),
				});
				footerCurrencySetting.currentValue = config.footerCurrency;
				footerCurrencyRateSetting.currentValue = footerCurrencyRateLabel(config.footerCurrencyRate);
				if (config.enableCustomFooter) applyCustomFooter(ctx);
				ctx.ui.notify(
					`Updated ${id}: ${config.footerCurrency} · ${footerCurrencyRateSetting.currentValue}`,
					"info",
				);
				return;
			}
			if (id === "footerCurrencyRate") {
				updateConfig({ footerCurrencyRate: value === "-" ? null : Number(value) });
				footerCurrencyRateSetting.currentValue = footerCurrencyRateLabel(config.footerCurrencyRate);
				if (config.enableCustomFooter) applyCustomFooter(ctx);
				ctx.ui.notify(`Updated ${id}: ${footerCurrencyRateSetting.currentValue}`, "info");
				return;
			}
			if (id === "footerContextLimit") {
				updateConfig({ footerContextLimit: value as FooterContextLimit });
				footerContextLimitSetting.currentValue = config.footerContextLimit;
				footerContextLimitSetting.description = footerContextLimitDescription(
					config.footerContextLimit,
				);
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "footerGitStatsMode") {
				updateConfig({ footerGitStatsMode: value as FooterGitStatsMode });
				footerGitStatsSetting.currentValue = config.footerGitStatsMode;
				footerGitStatsSetting.description = footerGitStatsDescription(config.footerGitStatsMode);
				refreshFooterGitStats();
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "footerTokenRate") {
				const enabled = value === "on";
				updateConfig({ footerTokenRate: enabled });
				footerTokenRateSetting.currentValue = enabled ? "on" : "off";
				footerTokenRateSetting.description = footerTokenRateDescription(enabled);
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "footerTokenRateMode") {
				updateConfig({ footerTokenRateMode: value as FooterTokenRateMode });
				footerTokenRateModeSetting.currentValue = config.footerTokenRateMode;
				footerTokenRateModeSetting.description = footerTokenRateModeDescription(
					config.footerTokenRateMode,
				);
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "footerTokenRateTtft") {
				const enabled = value === "on";
				updateConfig({ footerTokenRateTtft: enabled });
				footerTokenRateTtftSetting.currentValue = enabled ? "on" : "off";
				footerTokenRateTtftSetting.description = footerTokenRateTtftDescription(enabled);
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "footerSessionTokens") {
				const enabled = value === "on";
				updateConfig({ footerSessionTokens: enabled });
				footerSessionTokensSetting.currentValue = enabled ? "on" : "off";
				footerSessionTokensSetting.description = footerSessionTokensDescription(enabled);
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "enableEditorPrefix") {
				const enabled = value === "on";
				updateConfig({ enableEditorPrefix: enabled });
				editorPrefixSetting.currentValue = enabled ? "on" : "off";
				editorPrefixSetting.description = enabled
					? "Show ❯ before the input line; color follows thinking level / bash mode."
					: "Plain input line, no ❯ glyph.";
				// pi 1.5.0 起 setEditorComponent 不会再把面板踢出渲染树：新编辑器等面板关闭后再出现。
				if (config.enableEditorPrefix) applyPromptEditor(ctx, { force: true });
				else clearPromptEditor(ctx, { force: true });
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			if (id === "footerNerdIcons") {
				const enabled = value === "on";
				updateConfig({ footerNerdIcons: enabled });
				footerNerdIconsSetting.currentValue = enabled ? "on" : "off";
				footerNerdIconsSetting.description = enabled
					? "Git, cache and token chips use Nerd Font glyphs. Turn off for plain text."
					: "Git, cache and token chips use plain text. No Nerd Font required.";
				ctx.ui.notify(`Updated ${id}: ${value}`, "info");
				return;
			}
			// 额外功能开关：字段名与配置布尔字段一一对应，切换后重启生效。
			const featureToggle = featureToggles[id];
			if (featureToggle) {
				updateConfig({ [id]: value === "on" } as Partial<Config>);
				featureToggle.apply(value === "on");
				ctx.ui.notify(`Updated ${id}: ${value} (next restart)`, "info");
				return;
			}
			switch (id) {
				case "toolLabelClip":
					updateConfig({
						toolLabelClip: pickToolLabelClip(value),
					});
					toolLabelClipSetting.currentValue = String(config.toolLabelClip);
					break;
				case "mode": {
					const mode = value as CompactStyleMode;
					modeSetting.description = modeSettingDescription(mode);
					hooks.applyStyleMode(mode, ctx, toolGrouping);
					return;
				}
				case "excludeRenderers":
					excludeSetting.currentValue = formatExcludeRenderers(config.excludeRenderers);
					excludeSetting.description = excludeRenderersDescription(config.excludeRenderers);
					return;
				case "diffViewMode":
					updateConfig({ diffViewMode: value as DiffViewMode });
					diffViewSetting.description = diffViewModeDescription(config.diffViewMode);
					break;
				case "diffIndicatorMode":
					updateConfig({ diffIndicatorMode: value as DiffIndicatorMode });
					diffIndicatorSetting.description = diffIndicatorDescription(config.diffIndicatorMode);
					break;
				case "diffPalette":
					updateConfig({ diffPalette: value as DiffPaletteMode });
					diffPaletteSetting.description = diffPaletteDescription(config.diffPalette);
					break;
				case "diffSplitMinWidth":
					updateConfig({
						diffSplitMinWidth: pickPositiveInt(value, DEFAULT_CONFIG.diffSplitMinWidth, 40, 300),
					});
					diffSplitSetting.currentValue = String(config.diffSplitMinWidth);
					break;
				case "editDiffCollapsedLines":
					updateConfig({
						editDiffCollapsedLines: pickEditDiffCollapsedLines(
							value,
							DEFAULT_CONFIG.editDiffCollapsedLines,
						),
					});
					diffCollapsedSetting.currentValue = String(config.editDiffCollapsedLines);
					break;
				case "writeDiffCollapsedLines":
					updateConfig({
						writeDiffCollapsedLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.writeDiffCollapsedLines,
							0,
							500,
						),
					});
					writeDiffCollapsedSetting.currentValue = String(config.writeDiffCollapsedLines);
					break;
				case "diffCollapsedPreviewLines":
					updateConfig({
						diffCollapsedPreviewLines: pickDiffCollapsedPreviewLines(
							value,
							DEFAULT_CONFIG.diffCollapsedPreviewLines,
						),
					});
					diffCollapsedPreviewSetting.currentValue = String(config.diffCollapsedPreviewLines);
					break;
				case "diffWordWrap":
					updateConfig({ diffWordWrap: value === "on" });
					diffWordWrapSetting.description = config.diffWordWrap
						? "Long diff lines wrap within the panel width."
						: "Long diff lines are truncated to the panel width.";
					break;
				case "expandedInputMaxLines":
					updateConfig({
						expandedInputMaxLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.expandedInputMaxLines,
							1,
							5_000,
						),
					});
					expandedInputSetting.currentValue = String(config.expandedInputMaxLines);
					break;
				case "expandedOutputMaxLines":
					updateConfig({
						expandedOutputMaxLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.expandedOutputMaxLines,
							1,
							5_000,
						),
					});
					expandedOutputSetting.currentValue = String(config.expandedOutputMaxLines);
					break;
				case "expandedPreviewMaxLines":
					updateConfig({
						expandedPreviewMaxLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.expandedPreviewMaxLines,
							10,
							50_000,
						),
					});
					expandedMaxSetting.currentValue = String(config.expandedPreviewMaxLines);
					break;
				case "useSummaryTitlesAsThinkingTitle":
					updateConfig({ useSummaryTitlesAsThinkingTitle: value === "on" });
					break;
				case "previewLines":
					updateConfig({ previewLines: pickPositiveInt(value, DEFAULT_CONFIG.previewLines, 0) });
					thinkingPreviewSetting.currentValue = String(config.previewLines);
					break;
				case "completedPreviewLines":
					updateConfig({
						completedPreviewLines: value === "follow" ? null : pickCompletedPreviewLines(value),
					});
					completedThinkingPreviewSetting.currentValue =
						config.completedPreviewLines === null ? "follow" : String(config.completedPreviewLines);
					break;
				case "animationIntervalMs":
					updateConfig({
						animationIntervalMs: pickPositiveNumber(value, DEFAULT_CONFIG.animationIntervalMs),
					});
					thinkingAnimationSetting.currentValue = String(config.animationIntervalMs);
					break;
				case "thinkingExpandedMaxLines":
					updateConfig({
						thinkingExpandedMaxLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.thinkingExpandedMaxLines,
							10,
							50_000,
						),
					});
					thinkingExpandedSetting.currentValue = String(config.thinkingExpandedMaxLines);
					break;
				case "thinkingLiveSummary":
					updateConfig({ thinkingLiveSummary: value === "on" });
					thinkingLiveSummarySetting.currentValue = config.thinkingLiveSummary ? "on" : "off";
					break;
				case "thinkingSummaryLimit":
					updateConfig({
						thinkingSummaryLimit: pickPositiveInt(
							value,
							DEFAULT_CONFIG.thinkingSummaryLimit,
							0,
							50,
						),
					});
					thinkingSummaryLimitSetting.currentValue = String(config.thinkingSummaryLimit);
					break;
				case "thinkingDocumentMaxLines":
					updateConfig({
						thinkingDocumentMaxLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.thinkingDocumentMaxLines,
							0,
							50_000,
						),
					});
					thinkingDocumentMaxLinesSetting.currentValue = String(config.thinkingDocumentMaxLines);
					break;
				case "showRawThinking":
					updateConfig({ showRawThinking: value === "on" });
					showRawThinkingSetting.currentValue = config.showRawThinking ? "on" : "off";
					break;
				case "stickyUserMessage": {
					updateConfig({ stickyUserMessage: value === "on" });
					stickyUserMessageSetting.description = config.stickyUserMessage
						? "Fullscreen: pin a user message's first line once it scrolls off the top edge, until the next one takes over."
						: "User messages scroll normally.";
					break;
				}
				case "scrollButtonMode": {
					updateConfig({ scrollButtonMode: value as ScrollButtonMode });
					scrollButtonSetting.description =
						config.scrollButtonMode === "dock"
							? "Fullscreen: show the extension's compact Jump to latest row."
							: "Fullscreen: use Pi's native floating Jump to latest overlay.";
					break;
				}
				case "cleanCopy": {
					updateConfig({ cleanCopy: value === "on" });
					cleanCopySetting.description = config.cleanCopy
						? "Fullscreen selection copy drops tool tree guides, code-box borders and expand hints."
						: "Fullscreen selection copy keeps rendered guides and hints.";
					break;
				}
				case "showStartupHeader": {
					const enabled = value === "on";
					updateConfig({ showStartupHeader: enabled });
					startupHeaderSetting.description = config.showStartupHeader
						? "Show the custom startup header (mascot + tips + Loaded) on new sessions."
						: "Use Pi's native startup header instead.";
					// 实时切换：on → 自定义 header；off → 官方默认 header。
					if (enabled) applyStartupHeader(ctx);
					else clearStartupHeader(ctx);
					break;
				}
				case "startupAnimation":
					updateConfig({ startupAnimation: value === "on" });
					startupAnimationSetting.description = config.startupAnimation
						? "Play the π mascot build-up once per process."
						: "Always show the settled mascot frame (also skips replay on /reload).";
					break;
				case "startupSlogan":
					updateConfig({ startupSlogan: value === "(off)" ? "" : value });
					sloganSetting.currentValue = config.startupSlogan || "(off)";
					sloganSetting.description = sloganDescription();
					break;
				case "startupSloganColor":
					updateConfig({ startupSloganColor: value as Config["startupSloganColor"] });
					break;
				case "quietStartup": {
					const on = value === "on";
					updateConfig({ quietStartup: on });
					quietStartupSetting.description = on
						? "Hide Pi's native startup resource listing (header Loaded panel covers it). Next session applies."
						: "Keep Pi's native startup resource listing.";
					// 显式写入 Pi 自家配置（~/.pi/agent/settings.json），下会话生效。
					try {
						createQuietStartupFile().write(on);
					} catch {
						/* best effort */
					}
					break;
				}
				case "completionBellAfterSec":
					updateConfig({
						completionBellAfterSec: pickPositiveInt(
							value,
							DEFAULT_CONFIG.completionBellAfterSec,
							0,
							3600,
						),
					});
					completionBellSetting.currentValue = String(config.completionBellAfterSec);
					break;
				case "liveToolPreviewLines":
					updateConfig({
						liveToolPreviewLines: pickPositiveInt(
							value,
							DEFAULT_CONFIG.liveToolPreviewLines,
							1,
							50,
						),
					});
					livePreviewLinesSetting.currentValue = String(config.liveToolPreviewLines);
					break;
				case "streamThrottleMs":
					updateConfig({
						streamThrottleMs: pickPositiveInt(value, DEFAULT_CONFIG.streamThrottleMs, 0, 1_000),
					});
					streamThrottleSetting.currentValue = String(config.streamThrottleMs);
					break;
				default:
					return;
			}
			compactThinking?.updateConfig(getCompactThinkingConfig());
			hooks.refreshCurrentTranscript(ctx);
			ctx.ui.notify(`Updated ${id}: ${value}`, "info");
		};

		// Progressive disclosure（NN/g + Android settings guidelines）：
		// Essentials 9 项 + Advanced 11 项常用键由 PANEL_VISIBLE_KEYS 白名单决定；
		// 其余键仍读值生效，但不进面板，全量说明见 docs/CONFIG.md。
		const allSections: CcstyleSection[] = [
			{
				id: "essentials",
				label: "Essentials",
				items: [
					modeSetting,
					stickyUserMessageSetting,
					livePreviewToggle.setting,
					startupHeaderSetting,
					diffViewSetting,
					diffIndicatorSetting,
					thinkingLiveSummarySetting,
					footerNerdIconsSetting,
					footerContextLimitSetting,
				],
			},
			{
				id: "advanced-style",
				label: "Style",
				items: [excludeSetting],
			},
			{
				id: "advanced-features",
				label: "Features",
				items: [
					sessionReferenceToggle.setting,
					subagentAutocompleteToggle.setting,
					contextCommandToggle.setting,
					agentSummaryToggle.setting,
					workingMessageToggle.setting,
					aliasesToggle.setting,
					escSteerToggle.setting,
					doubleEscClearToggle.setting,
					compactionProgressToggle.setting,
					statuslineToggle.setting,
				],
			},
			{
				id: "advanced-ui",
				label: "UI",
				items: [
					expandedInputSetting,
					expandedOutputSetting,
					expandedMaxSetting,
					toolLabelClipSetting,
					scrollButtonSetting,
					cleanCopySetting,
					startupAnimationSetting,
					sloganSetting,
					sloganColorSetting,
					quietStartupSetting,
					completionBellSetting,
					livePreviewLinesSetting,
					streamThrottleSetting,
					editorPrefixSetting,
				],
			},
			{
				id: "advanced-diff",
				label: "Diff",
				items: [
					diffPaletteSetting,
					diffSplitSetting,
					diffCollapsedSetting,
					writeDiffCollapsedSetting,
					diffCollapsedPreviewSetting,
					diffWordWrapSetting,
				],
			},
			{
				id: "advanced-thinking",
				label: "Thinking",
				items: [
					thinkingTitleSetting,
					thinkingPreviewSetting,
					completedThinkingPreviewSetting,
					thinkingAnimationSetting,
					thinkingExpandedSetting,
					thinkingSummaryLimitSetting,
					thinkingDocumentMaxLinesSetting,
					showRawThinkingSetting,
				],
			},
			{
				id: "advanced-footer",
				label: "Footer",
				items: [
					customFooterSetting,
					footerTokenRateSetting,
					footerTokenRateModeSetting,
					footerTokenRateTtftSetting,
					footerSessionTokensSetting,
					footerCurrencySetting,
					footerCurrencyRateSetting,
					footerGitStatsSetting,
					pluginChipsSetting,
				],
			},
		];

		const sections: CcstyleSection[] = allSections
			.map((section) => ({
				...section,
				items: section.items.filter((item) => PANEL_VISIBLE_KEYS.has(item.id)),
			}))
			.filter((section) => section.items.length > 0);

		let activeSection = 0;
		let valueColumnWidth = 0;
		const baseSettingsTheme = getSettingsListTheme();
		const settingsTheme = {
			...baseSettingsTheme,
			// 值右对齐（OpenCode 新版设置同样的排版）；选中值显示 ‹ value ›。
			// SettingsList 把值列限制在 width - labelColumn - 6，补齐到这里即贴近右边缘。
			value: (text: string, selected: boolean) => {
				const inner = selected ? `‹ ${text} ›` : text;
				const pad = Math.max(0, valueColumnWidth - visibleWidth(inner));
				return (
					" ".repeat(pad) +
					(selected ? theme.fg("accent", inner) : baseSettingsTheme.value(text, false))
				);
			},
		};
		const lists = sections.map(
			(section) =>
				new SettingsList(
					section.items,
					// 9 项 Essentials 一屏放下，不因 8 行上限藏一项。
					Math.min(12, Math.max(section.items.length, 1)),
					settingsTheme,
					onSettingChange,
					() => done(),
					{ enableSearch: false },
				),
		);

		const activeList = () => lists[activeSection]!;

		const switchSection = (delta: number) => {
			if (nestedSubmenuOpen) return;
			activeSection = (activeSection + delta + sections.length) % sections.length;
		};

		/** 数值项：当前选中项有 submenu + values 时，Space 仅循环预设，不打开子面板。 */
		const cyclePresetInList = (list: InstanceType<typeof SettingsList>): boolean => {
			const internal = list as unknown as {
				submenuComponent: unknown;
				items: {
					id: string;
					currentValue: string;
					submenu?: unknown;
					values?: readonly string[];
				}[];
				selectedIndex: number;
			};
			if (internal.submenuComponent) return false;
			const item = internal.items[internal.selectedIndex];
			if (!item?.submenu || !item.values?.length) return false;
			const i = item.values.indexOf(item.currentValue);
			item.currentValue = item.values[i === -1 ? 0 : (i + 1) % item.values.length]!;
			onSettingChange(item.id, item.currentValue);
			return true;
		};

		return {
			render(width: number): string[] {
				const safeWidth = Math.max(0, Math.floor(width));
				const rule = renderPanelRule(theme, safeWidth);
				const active = sections[activeSection];
				const labelWidths = (active?.items ?? []).map((item: { label: string }) =>
					visibleWidth(item.label),
				);
				const maxLabelWidth = Math.min(36, Math.max(0, ...labelWidths));
				valueColumnWidth = Math.max(1, safeWidth - maxLabelWidth - 6);
				// SettingsList 行末自带 2 列边距；与 tab 栏计数右边缘对齐。
				const body = activeList().render(safeWidth);
				// SettingsList 的计数行移到 tab 栏右侧；提示行由面板页脚统一，避免两行重复。
				const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "").trim();
				const listBody = body.filter((line: string) => {
					const text = plain(line);
					if (/^\(\d+\/\d+\)$/.test(text)) return false;
					const lower = text.toLowerCase();
					return !(lower.includes("to change") && lower.includes("to cancel"));
				});
				while (listBody.length > 0 && listBody[listBody.length - 1] === "") listBody.pop();

				const selected = (activeList() as unknown as { selectedIndex: number }).selectedIndex + 1;
				const count = active?.items.length ?? 0;
				const counter = count > 1 ? `${selected}/${count}` : "";

				// 选中行整行底色：SettingsList 逐行拼接，拿不到整行背景，
				// 因此在渲染后按光标行补一次底色（内层 fg 重置不影响背景）。
				const rows = listBody.map((line: string) => {
					if (typeof theme.bg !== "function" || !plain(line).startsWith("→")) return line;
					const padded = line + " ".repeat(Math.max(0, safeWidth - visibleWidth(line)));
					try {
						return theme.bg("selectedBg", padded);
					} catch {
						return line;
					}
				});

				// Frame: top rule · tabs · mid rule · settings · mid rule · footer · bottom rule
				return [
					rule,
					renderSectionTabBar(theme, sections, activeSection, safeWidth, counter),
					rule,
					...rows,
					rule,
					truncateToWidth(
						theme.fg(
							"dim",
							nestedHint ||
								`  ↑↓ move · Enter/Space change · Tab/Shift+Tab sections · ${capitalizeKey(selectCancelShortcutText())} close`,
						),
						safeWidth,
					),
					rule,
				];
			},
			invalidate() {
				for (const list of lists) list.invalidate();
			},
			handleInput(data: string) {
				if (!nestedSubmenuOpen && isForwardTabKey(data)) {
					switchSection(1);
					tui.requestRender();
					return;
				}
				if (!nestedSubmenuOpen && isBackTabKey(data)) {
					switchSection(-1);
					tui.requestRender();
					return;
				}
				const list = activeList();
				// Space 循环预设（数值项不进子面板）；Enter 打开子面板输入自定义值。
				if (data === " " && cyclePresetInList(list)) {
					tui.requestRender();
					return;
				}
				list.handleInput?.(data);
				tui.requestRender();
			},
		};
	}, blocked);
	// 面板卸下后主 transcript 重新挂载；再刷一次，吃掉打开期间扫树失败的切换。
	hooks.refreshCurrentTranscript(ctx, toolGrouping);
}
