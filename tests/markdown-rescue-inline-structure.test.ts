import assert from "node:assert/strict";
import { test } from "node:test";
import { rescueInlineStructure } from "../extensions/renderer/markdown-enhance.ts";

// SWE-2 line 202 实际输出（原样）
const SWE2 = `我懂了——**"渲染"在这里有两个含义**，你之前理解的渲染可能不一样：##你想要的"渲染"是哪种？**A.占位符变图片（kitty图形）**→在预览卡片里按\`Ctrl+O\`展开就有**B.\`[#image N]\`在文本里消失，图片替换进去**→pi-paster的设计就是**占位符替换**，但**只在编辑器内**。提交后：-\`[#image4]\`还在你的用户消息文本里（这就是你看到的）-真正的图片走\`event.images\`数组送到模型-**预览消息**（\`paster-preview\`）单独渲染图片本体##看你的截图里你贴的这段：\`\`\`[#image4]类似于这样的都没有对md进行渲染
\`\`\`**\`[#image4]\`显示成这样是对的**——pi-paster就是用占位符引用图片，**它不会把占位符替换成图片本体**。你想"md渲染"是不是指**编辑器内粘贴时预览**？那个在 \`customEditor.showImagePreview\`控制，但我们\`IMAGE_PASTER_OPTIONS\`里**设了\`false\`**：\`\`\`tscustomEditor:{
 enabled:true,showImagePreview:false,←粘贴时不在编辑器上方画kitty图deletePlaceholderAsBlock:true,}\`\`\`因为当时注释说"光标悬停预览每次移动都重编码kitty图形，粘贴即卡"。##三个选择|选项|效果||---|---|
| **A.开\`showImagePreview:true\`** |粘贴瞬间编辑器上方显示小预览，但要重绘kitty图（粘贴时可能卡） |
| **B.保持现状** |\`[#imageN]\`只在文本里，图片走预览卡片（Ctrl+O看） |
| **C.改\`submittedPreviewStyle:"raw"\`** |提交后图片直接在消息流里铺开，不用Ctrl+O|你要哪个？我倾向**C**——提交后图片就铺开，比collapsible友好。`;

test("rescue ## 黏行：## 前补空行，## 后无空格时补空格", () => {
	const out = rescueInlineStructure(SWE2);
	// ##你想要的"渲染"是哪种 → 应独立成行（## 后补空格符合 marked 规范）
	assert.match(out, /\n\n## 你想要的"渲染"是哪种/);
	// ##看你的截图里 → 独立成行
	assert.match(out, /\n\n## 看你的截图里/);
	// ##三个选择 → 独立成行
	assert.match(out, /\n\n## 三个选择/);
});

test("rescue 表格：表头前补空行", () => {
	const out = rescueInlineStructure(SWE2);
	// 表头 |选项|效果| 应独立成行
	assert.match(out, /\n\n\|选项\|效果\|/);
	// 分隔行 |---|---| 紧跟表头
	assert.match(out, /\|选项\|效果\|\n\|---\|---\|/);
});

test("rescue 代码块：``` 前补空行", () => {
	const out = rescueInlineStructure(SWE2);
	// ` ...设了`false`**：```ts ` 中的 ``` 前应有空行
	assert.match(out, /\*\*：\n\n```ts/);
	// `}```因为当时` 中闭合 ``` 也应独立成行
	assert.match(out, /\}\n\n```因为当时/);
});

test("恒等：已经规范的 markdown 不变", () => {
	const clean = `# 标题\n\n| A | B |\n| --- | --- |\n| x | y |\n\n\`\`\`js\ncode\n\`\`\`\n`;
	assert.equal(rescueInlineStructure(clean), clean);
});

test("不破坏行内 `##` 代码引用", () => {
	const inline = "C# 是语言，注释用 `## note` 表示";
	assert.equal(rescueInlineStructure(inline), inline);
});

test("行首 `##标题`（## 后无空格）→ `## 标题`", () => {
	const input = "##标题无空格";
	assert.equal(rescueInlineStructure(input), "## 标题无空格");
});

test("行首 `## `（已规范）不变", () => {
	const input = "## 标题";
	assert.equal(rescueInlineStructure(input), "## 标题");
});

test("`a#b`（单个 #）不拆", () => {
	const input = "C# 语言";
	assert.equal(rescueInlineStructure(input), "C# 语言");
});

test("不破坏 fence 内的 `##`", () => {
	const fenced = "```\n## 这是注释\n```\n";
	assert.equal(rescueInlineStructure(fenced), fenced);
});

test("不破坏 user 想要的 ## 字面量（行首）", () => {
	// ## 在行首但后面没东西 → 不拆
	const edge = "foo ##  \nbar";
	assert.equal(rescueInlineStructure(edge), edge);
});
