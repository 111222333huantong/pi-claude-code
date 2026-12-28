/**
 * Compact 模式的组件容器查找：惰性容器（isHoldingBack）与 children 同步重入
 * （Pi-Bolt 等）保护。#118 的守卫逻辑从单文件 compact-mode 拆到共享模块，
 * 供回合引擎、尾行与视图层共用同一份 childrenReadGuard 状态。
 */
import { walkComponentTree } from "../utils/component-tree.ts";
import { TOOL_GROUPING_PARENT_KEY } from "../utils/patch-keys.ts";
import { getToolMouseTui } from "./mouse/scroll.ts";

export type ContainerLookup =
	| { status: "found"; container: any }
	| { status: "deferred" }
	| { status: "missing" };

export type CompactContainerAccess = {
	isDeferredContainer: (value: any) => boolean;
	safeChildrenOf: (container: any) => any[] | undefined;
	findContainerState: (target: any, keyed?: any) => ContainerLookup;
	tailContainerStateOf: (anchor: any) => ContainerLookup;
	hostContainerStateOf: (host: any) => ContainerLookup;
	tailHostContainerState: (tail: any) => ContainerLookup;
	tailContainerOf: (anchor: any) => any;
	removeTailHost: (tail: any) => boolean;
};

export function createCompactContainerAccess(): CompactContainerAccess {
	const childrenReadGuard = new WeakSet<object>();

	const isDeferredContainer = (value: any): boolean =>
		Boolean(
			value &&
				typeof value === "object" &&
				(value.isHoldingBack === true || childrenReadGuard.has(value)),
		);

	const safeChildrenOf = (container: any): any[] | undefined => {
		if (!container || typeof container !== "object" || isDeferredContainer(container)) {
			return undefined;
		}
		childrenReadGuard.add(container);
		try {
			const children = container.children;
			return Array.isArray(children) ? children : undefined;
		} finally {
			childrenReadGuard.delete(container);
		}
	};

	const findContainerState = (target: any, keyed?: any): ContainerLookup => {
		if (keyed && typeof keyed === "object") {
			if (isDeferredContainer(keyed)) return { status: "deferred" };
			if (safeChildrenOf(keyed)?.includes(target)) return { status: "found", container: keyed };
		}
		let found: any;
		let deferred = false;
		walkComponentTree(getToolMouseTui(), (value: any) => {
			if (found) return false;
			if (isDeferredContainer(value)) {
				deferred = true;
				return false;
			}
			if (safeChildrenOf(value)?.includes(target)) {
				found = value;
				return false;
			}
			return undefined;
		});
		if (found) return { status: "found", container: found };
		return deferred ? { status: "deferred" } : { status: "missing" };
	};

	const tailContainerStateOf = (anchor: any): ContainerLookup =>
		findContainerState(anchor, anchor?.[TOOL_GROUPING_PARENT_KEY]);

	const hostContainerStateOf = (host: any): ContainerLookup => findContainerState(host);

	const tailHostContainerState = (tail: any): ContainerLookup => {
		const cached = tail.container;
		if (cached && typeof cached === "object") {
			if (isDeferredContainer(cached)) return { status: "deferred" };
			if (safeChildrenOf(cached)?.includes(tail.host))
				return { status: "found", container: cached };
		}
		return hostContainerStateOf(tail.host);
	};

	const tailContainerOf = (anchor: any): any => {
		const state = tailContainerStateOf(anchor);
		return state.status === "found" ? state.container : undefined;
	};

	const removeTailHost = (tail: any): boolean => {
		const state = tailHostContainerState(tail);
		if (state.status === "deferred") return false;
		if (state.status === "found") state.container?.removeChild?.(tail.host);
		return true;
	};

	return {
		isDeferredContainer,
		safeChildrenOf,
		findContainerState,
		tailContainerStateOf,
		hostContainerStateOf,
		tailHostContainerState,
		tailContainerOf,
		removeTailHost,
	};
}
