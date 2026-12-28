<p align="center">
  <a href="https://pi.dev/packages?name=pi-claude-code"><img alt="Pi package catalog" src="https://img.shields.io/badge/Pi-package-58B7FF?style=flat-square"></a>
  <a href="https://www.npmjs.com/package/pi-claude-code"><img alt="npm version" src="https://img.shields.io/npm/v/pi-claude-code?style=flat-square&color=66E3C4"></a>
  <a href="https://www.npmjs.com/package/pi-claude-code"><img alt="npm downloads" src="https://img.shields.io/npm/dm/pi-claude-code?style=flat-square&color=58B7FF"></a>
  <a href="https://github.com/111222333huantong/pi-claude-code/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/111222333huantong/pi-claude-code/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/111222333huantong/pi-claude-code/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-66E3C4?style=flat-square"></a>
  <a href="#compatibility"><img alt="Node.js 22.19+ or 24" src="https://img.shields.io/badge/Node.js-%E2%89%A522.19%20%C2%B7%2024-66E3C4?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://github.com/111222333huantong/pi-claude-code/blob/main/README.md">简体中文</a> · <strong>English</strong>
</p>

# pi-claude-code

> Claude Code's terminal feel, inside Pi — with `/rewind` checkpoints: tool cards
> and collapsing, rich diffs, a compact turn view, a two-line statusline and six
> themes. No extra built-in tools — install and `/reload`.

> **This is a TUI renderer, not a Claude subscription provider.** The
> [`earendil-works/pi-claude-code`](https://github.com/earendil-works/pi-claude-code)
> project handles Claude Pro/Max login; this package only changes rendering and
> never sends requests or touches credentials.

<p align="center">
  <a href="https://github.com/user-attachments/assets/6c858000-fdad-43f9-957f-4d0278648498"><img src="./assets/readme/preview.webp" alt="pi-claude-code terminal screenshot: mascot header, two-line statusline and the fullscreen back-to-bottom button" width="100%"></a>
</p>

<p align="center"><sub>Click the cover to play the demo video · <a href="#install">Install</a> · <a href="#why-install-it">Why install it</a> · <a href="#preview">More screenshots</a> · <a href="#features">Features</a> · <a href="#configuration">Configuration</a> · <a href="#choosing-between-similar-extensions">Comparison</a> · <a href="#faq">FAQ</a></sub></p>

## Install

```bash
pi install npm:pi-claude-code

# GitHub
pi install git:github.com/111222333huantong/pi-claude-code
```

Run `/reload` after installation.

Try it without changing `settings.json`:

```bash
pi -e npm:pi-claude-code
```

When installing manually with npm:

```bash
npm install pi-claude-code
```

## Why install it

- **Safe to let the agent edit code**: `/rewind` snapshots files into a shadow git
  repo (never touches your `.git`) before the first `edit`/`write` of each turn;
  restore code to any earlier user turn, truncate the conversation and refill the
  original prompt. This is the clearest difference from upstream.
- **Tool output stops flooding the screen**: Read / Bash / Edit / Write collapse to
  a one-line summary; long output shows `… +N more lines` and expands on click.
- **Diffs you can actually read**: inline highlights for edit / write, side-by-side
  layout, word wrap and `⋮ N lines` gaps; WSL and Windows paths resolve the same
  way as the official tools.
- **Two densities**: `on` for roomy cards, `compact` for dense turns, `off` to hand
  rendering back to Pi.
- **Long sessions stay fast**: context usage, session tokens and git stats are all
  event-driven caches, not per-frame session walks — Pi stays smooth after hours
  (a same-gen footer got an issue for pinning CPU at 100% on long sessions).
- **Small conveniences**: `/context` breakdown, `/loaded` resource inventory and
  `@` references to past sessions / subagents.

## Preview

Demo video via the cover at the top. Close-ups below:

**Tool cards and collapsing**: Read / Bash calls in one turn merge into a group; the
header reports the group's **total time**, each row its output volume (`12 lines` /
`3 matches`), and `click to show more` expands it.

<img src="./assets/readme/tool-cards.webp" alt="Tool group: Multiple Tools: 4 done · Read×3, Bash×1, with one collapsed summary row per call" width="100%">

**Compact mode**: at turn end, one line summarising commands, files, failures, time, tok/s and TTFT.

<img src="./assets/readme/compact-mode.webp" alt="Compact mode: Ran 4 commands, read 4 files, 1 failed · 31.9s · 47.2 tok/s · TTFT 2.7s, followed by the prompt and the two-line statusline" width="100%">

**`/context`**: usage breakdown with right-aligned token and percentage columns plus cache-hit stats; Enter previews the selected row.

<p align="center"><img src="./assets/readme/context-dialog.webp" alt="Context Usage dialog: eight part rows with right-aligned token/percentage columns and the footer hint ↑↓ select · Click / Enter to preview · [esc] close" width="70%"></p>

**`/rewind`**: lists the last 20 user turns; pick "code + conversation" to restore files to before that turn, truncate the conversation and refill the original prompt (`rewindCodeSnapshots: false` disables code snapshots).

## Features

| Feature                     | Description                                                                               | Entry point                                     |
| --------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Claude Code UI              | Tool summaries, expand/collapse, rich edit/write diffs, and `on` / `compact` / `off` modes | `/ccstyle`                                      |
| Diagnostics                 | Versions, patch-chain order, compat drift, footer owner and config paths                  | `/ccstyle diag`                                 |
| Fullscreen mode             | Tool card/group expand and collapse on click, previews, hover highlight, and a back-to-bottom button | `--tui-mode fullscreen` (default since pi 1.5) |
| Settings panel              | `Style / Features / UI / Diff / Thinking / Footer` tabs                                   | `/ccstyle`                                      |
| Context inspection          | Usage breakdown and previews for the system prompt, memory, skills, tools definition, and messages | `/context`                                      |
| Rewind                      | Restore files to before an earlier prompt and optionally roll the conversation back with the prompt refilled | `/rewind` |
| Session/Subagent references | Search and inject effective context from previous Sessions or existing SubAgents          | `@`                                             |
| Loaded resources            | Animated mascot header with a Loaded resource panel                                       | `/loaded`                                       |
| Image paste                 | On Linux, Ctrl+V inserts an `[Image N]` marker and attaches the image on submit; text/image paths fall back | Automatic; disable with `enableImagePaster: false` |
| Statusline (this fork)      | Two-line footer: model/ctx/cache/rate/cost/run/mcp/ext + cwd/git, plain text, theme-aware                | `/statusline`                                   |
| Status bar (upstream)       | Shows model, context, cache, cost, the conversation token total, and git; also works with `@narumitw/pi-usage` for live quota. Git/cache/token Nerd Font icons can be turned off | `/ccstyle` (applies when `/statusline` is off)                                      |
| Theme                       | Bundled CC Dark / CC Light / CC Dark HC / CC Light HC / Catppuccin Mocha / Catppuccin Latte themes                   | `/settings` → Theme                             |

> See [Relationship to upstream](#relationship-to-upstream) for what this fork adds.

Renderer snapshots for `on` / `compact` modes: [default](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/tool-render-examples-default.md) · [compact](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/tool-render-examples-compact.md)

## Configuration

`/ccstyle` works best with defaults: **9 Essentials** on the first panel page, 11 more common keys under the `Advanced` tabs. Every other key still applies but stays out of the panel; see [`docs/CONFIG.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/docs/CONFIG.md) for the full list.

```jsonc
{
  // Essentials (first /ccstyle page, 9 items)
  "mode": "on",                      // on / compact / off
  "stickyUserMessage": true,         // pin user messages in fullscreen
  "liveToolPreview": true,           // live bash/grep output tail
  "showStartupHeader": true,         // startup logo + tips
  "diffViewMode": "auto",            // auto / split / unified
  "diffIndicatorMode": "bars",       // bars / classic / none
  "thinkingLiveSummary": true,       // two-line collapsed + full expand
  "footerNerdIcons": "auto",         // nerd / plain / auto
  "footerContextLimit": "window"     // window / compaction / both
}
```

```jsonc
{
  // Advanced (pick a tab inside /ccstyle)
  "excludeRenderers": [],
  "scrollButtonMode": "dock",
  "startupSlogan": "",
  "startupSloganColor": "accent",
  "completionBellAfterSec": 0,
  "editDiffCollapsedLines": "auto",
  "diffSplitMinWidth": 120,
  "showRawThinking": false,
  "footerCurrency": "USD",
  "footerCurrencyRate": null,
  "rewindCodeSnapshots": true        // shadow-git snapshots for /rewind
}
```

> **Design principle**: every config item asks the user to make a design decision.
> This extension aims for a **Claude Code experience that works out of the box** —
> 9 Essentials cover 95% of use cases, 11 common keys stay in Advanced, and the rest
> still apply but stay out of the panel. Full reference: `docs/CONFIG.md`.

> `thinkingLiveSummary: true` is the document mode: collapsed shows only the status line (OpenCode-style),
> and expanding renders the full reasoning document without replacing the original text. Set
> `thinkingSummaryLimit` to 1+ to preview the latest N original lines under the status line.
> Provider `**Section title**` blocks are preserved as document sections. Set it to `false` to restore
> the legacy raw preview (`thinkingExpandedMaxLines` only applies there; `showRawThinking` is
> kept for compatibility, while document mode always shows the full text).
> The status word uses text color,
> the current section and body use muted, and the left rule uses dim — the same hierarchy as tool cards
> (title / body / tree line), with no italics. The `│` rule sits in the same column as the tool tree,
> and body text sits in the same column as tool titles and expanded-section bodies. The expanded view
> keeps the same dim left rule; the collapsed view is header-only, with the hover-only `expand` /
> `collapse` action inline at the end of the status line. Hovering brightens the action, and the whole
> block is clickable. While active, the header uses OpenCode's braille snake spinner
> (`⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏`, 90ms per frame) while the status word stays static; the working
> spinner below keeps its own star glyph and verb shimmer.
> For extreme documents, `thinkingDocumentMaxLines` can cap the expanded view to a tail window
> (for example 2000); the default `0` still shows the full text. Streaming uses two gears: normal
> coalescing by `streamThrottleMs`, plus a short catch-up drain once more than 8 frames are pending.

This fork's statusline uses its own file, `~/.pi/agent/statusline.json` (toggle with `/statusline`, or the Features tab in `/ccstyle`). Saved changes apply automatically; `/statusline worktree on|off` toggles the L2 worktree segment immediately:

```js
{
  "enabled": true,       // master switch; off falls back to the upstream footer (then Pi native)
  "showWorktree": true   // show wt <name> on line 2
}
```

> [!TIP]
> **Fullscreen**: expanded diffs always show every line. When expanded Input/Output exceeds the line cap, the footer shows `… +N more lines`; click for the full preview, click again to collapse.

> [!NOTE]
> **Mermaid rendering**: set `markdown.mermaid` to `final` (`/settings`) so it renders once instead of every frame.

## Local development

```bash
./test.sh            # macOS/Linux; needs node and pi
./test.bat           # Windows; runs test.sh through Git Bash
pi -e .              # one run, does not edit settings.json
```

## Compatibility

- Node.js `>=22.19.0` (CI covers 22.19 + 24.x), Pi `^1.5.1` (uses the injected
  keybinding hints, `messageTypes` and `ctx.ui.custom({ blocked })` from pi 1.5.x)

### Coexisting with other UI extensions

**Not recommended** to install alongside `pi-open-tui` / `pi-ui-extension` or any
extension that patches the same assistant/tool components: the last-loaded patch
wins via `Symbol.for` slots, so one side silently stops rendering. If ccstyle
looks inactive, run `/ccstyle diag` to see who owns each patch, then
`/ccstyle off` + `/ccstyle on` or uninstall the other UI. Same goes for upstream
`pi-cc-extensions` / `pi-claude-code-tui` (see FAQ).

## FAQ

**Can I install it alongside upstream `pi-cc-extensions` or `pi-claude-code-tui`?**
No. They patch the same renderer components, so they will fight over the screen.
This package already includes the upstream features — install only one.

**Can I install it alongside `pi-open-tui` / `pi-ui-extension`?**
Not recommended — same patching conflict (see *Coexisting with other UI
extensions* above).

**What does the ⚡ marker in the statusline mean?**
Context usage is within 90% of the auto-compact threshold
(`contextWindow − reserveTokens`) — the next compaction is about to trigger.

**Tool output is collapsed by default. Can it stay expanded?**
Click a card to expand it; to widen the limit permanently, raise
`expandedInputMaxLines` / `expandedOutputMaxLines` on the UI tab of `/ccstyle`.

**How do I enable fullscreen?**
Pass `pi --tui-mode fullscreen` (default since pi 1.5). Drop it to go back.

**The statusline does not show up.**
Run `/statusline on`, then `/reload`. If the upstream footer is enabled too, turn
off `enableCustomFooter` on the Features tab of `/ccstyle` — they are mutually
exclusive.

**High CPU or choppy scrolling during long replies?**
Pi 1.x re-lexes and re-wraps the whole Markdown body on every token (1.5 reuses
render slots, but the full recompute remains). This extension merges
those redraws to roughly 10fps (`streamThrottleMs: 100`). Use `50` for a snappier
stream, `150`/`250` to save more CPU, or `0` to redraw every token.

**Anything to know on Windows / WSL?**
`write` uses Pi's official path resolution, so WSL `/mnt/c/...` lands on the real
C: drive. On Linux the extension handles Ctrl+V (`[Image N]` + image attachment); Windows/macOS use pi's native Ctrl+V (path insertion).

**How do I go back to native rendering?**
`/ccstyle off` restores it immediately; config lives in
`~/.pi/agent/pi-cc-extensions.json` — delete it to reset.

## Recommended companions

| Extension                                | Purpose                                                      |
| ---------------------------------------- | ------------------------------------------------------------ |
| `npm:@arhen/pi-core-subagent`            | Parallel SubAgents, DAG scheduling, worktree isolation (no bottom-docked panel) |
| `npm:@tintinweb/pi-tasks`                | Claude Code-style task tracking and coordination             |
| `npm:pi-mcp-adapter`                     | On-demand MCP tool discovery with lower context usage        |
| `npm:pi-web-access`                      | Web search, URL fetching, GitHub cloning, PDF/video parsing  |
| `npm:@narumitw/pi-usage`                 | Current-account usage for Codex / Copilot / OpenRouter       |
| `npm:@juicesharp/rpiv-ask-user-question` | Multiple-choice questionnaire the model can ask you          |
| `git:github.com/DietrichGebert/ponytail` | Lazy-mode coding: forces the simplest working solution       |

> **Sharing the screen with `@arhen/pi-core-subagent`**: `subagent` spawns keep their built-in plan-graph rendering (human names, no UUIDs); `subagent_status/result/await/reply/steer/cancel` use this package's tool cards (short `runId` + human `taskId`). Its live widget sits above the editor and `/subagents peek` is on demand — no bottom-docked panel. Note: `@tintinweb/pi-tasks`' `TaskExecute` only speaks tintinweb's private RPC and degrades with arhen (tracking works, dispatch verbally). User-aborted tool waits collapse into a dim `Operation aborted` instead of echoing the raw message.

## Relationship to upstream

Forked from [`minuque/pi-cc-extensions`](https://github.com/minuque/pi-cc-extensions) (MIT).
All upstream rendering features are included; this fork maintains the parts below,
and the 2.0 refactor and performance work only happened here.

| Capability | This package (`pi-claude-code`) | Upstream (`pi-cc-extensions`) |
| --- | --- | --- |
| Code rollback | `/rewind` shadow-git snapshots + conversation truncation | None |
| Statusline | Two-line plain-text `/statusline` with its own `~/.pi/agent/statusline.json` | Single-line style via `/ccstyle` |
| Themes | 6 (4 CC themes + Catppuccin Mocha / Latte) | 4 CC themes |
| Trimming | Table copy, mermaid dialect enhance and OSC8 path links removed in favour of Pi natives | Still included |

They patch the same renderer components, so **do not install both**; see
*Coexisting with other UI extensions* above.

## Choosing between similar extensions

| What you want | Recommendation |
| --- | --- |
| Claude Code-style UI + `/rewind` code/conversation checkpoints + two-line statusline | This package |
| A broader all-in-one TUI (header, editor, environment detection, copy buttons) | `pi-open-tui` |
| Only Claude Code-style tool rows and rich diffs | `pi-claude-code-ui` |
| Multiple tool-row styles, silent mode and project config | `pi-compact-tools` |

This package only changes rendering and checkpoints. It adds no built-in tools and
does not change Pi's permission model.

## Contributing

Open an issue from the templates or send a PR; see [`CONTRIBUTING.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/CONTRIBUTING.md)
for conventions. Please report security issues privately via [`SECURITY.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/SECURITY.md).

## Credits

- Rich diffs are adapted from [`MasuRii/pi-tool-display`](https://github.com/MasuRii/pi-tool-display) (MIT). See [`extensions/renderer/tool/diff/ATTRIBUTION.md`](https://github.com/111222333huantong/pi-claude-code/blob/main/extensions/renderer/tool/diff/ATTRIBUTION.md).
- The startup mascot and Loaded panel are ported from [`timvdhoorn/cc-my-pi`](https://github.com/timvdhoorn/cc-my-pi) (MIT), inspired by [`Phoobobo/pi-claude-code-tui`](https://github.com/Phoobobo/pi-claude-code-tui) (MIT).

## License

[MIT](https://github.com/111222333huantong/pi-claude-code/blob/main/LICENSE) © minuque (fork annotations, see LICENSE)
