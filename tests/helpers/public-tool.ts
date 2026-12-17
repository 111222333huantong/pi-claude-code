import { resolveCcstyleToolRenderers } from "../../extensions/renderer/default-mode.ts";
import { WriteExecutionMetadataStore } from "../../extensions/renderer/tool/diff/write-execution.ts";

const defaultStore = new WriteExecutionMetadataStore();

/**
 * 生产装配等价物：Pi 先过 resolver 再构造 ToolExecutionComponent。
 * 测试直接构造组件时用它拿到 renderShell "self" 的 ccstyle 定义。
 */
export function publicToolDefinition(
	name: string,
	definition: any = { name },
	store: WriteExecutionMetadataStore = defaultStore,
): any {
	return resolveCcstyleToolRenderers(name, () => definition, store);
}
