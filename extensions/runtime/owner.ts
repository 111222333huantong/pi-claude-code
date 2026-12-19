/**
 * Runtime 所有权层：把「会话结束后仍存活」的订阅与定时器收口到可释放对象。
 *
 * 生命周期：
 * - RuntimeOwner：随扩展实例（/reload）生灭，记录所有 pi.on 退订函数。
 * - SessionScope：随 session_start 新建、session_shutdown 释放，持有会话级 timer。
 * - reason=new/resume/fork 只释放当前会话（同一扩展实例接着服务新会话）；
 *   reason=reload/quit 整层释放：先清会话资源，再退订全部工厂级订阅。
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { RUNTIME_OWNER_SLOT } from "../utils/patch-keys.ts";

export type ShutdownReason = "quit" | "reload" | "new" | "resume" | "fork";
export type EventHandler = (event: any, ctx: any) => unknown;

export type TimerHandle = {
	readonly active: boolean;
	clear(): void;
};

export type RuntimeStats = {
	subscriptions: number;
	activeSession: boolean;
	timers: number;
};

type SubscriptionApi = {
	on(event: string, handler: EventHandler): () => void;
};

const NOOP_TIMER: TimerHandle = Object.freeze({ active: false, clear() {} });

class ScopeTimer implements TimerHandle {
	active = true;
	private readonly handle: ReturnType<typeof setTimeout>;
	private readonly repeat: boolean;
	private readonly scope: SessionScope;

	constructor(fn: () => void, ms: number, repeat: boolean, scope: SessionScope) {
		this.repeat = repeat;
		this.scope = scope;
		const run = () => {
			if (!this.repeat) {
				this.active = false;
				this.scope.forget(this);
			}
			try {
				fn();
			} catch {
				// 定时器回调异常不得逃逸到宿主事件循环。
			}
		};
		this.handle = repeat ? setInterval(run, ms) : setTimeout(run, ms);
		(this.handle as unknown as { unref?: () => void }).unref?.();
	}

	clear(): void {
		if (!this.active) return;
		this.active = false;
		if (this.repeat) clearInterval(this.handle);
		else clearTimeout(this.handle);
		this.scope.forget(this);
	}
}

/** 会话级资源域：timer / interval 随会话释放，不跨 session 存活。 */
export class SessionScope {
	private readonly timers = new Set<ScopeTimer>();
	private readonly disposers = new Set<() => void>();
	private _disposed = false;

	get disposed(): boolean {
		return this._disposed;
	}

	get size(): number {
		return this.timers.size + this.disposers.size;
	}

	timer(fn: () => void, ms: number): TimerHandle {
		if (this._disposed) return NOOP_TIMER;
		const timer = new ScopeTimer(fn, ms, false, this);
		this.timers.add(timer);
		return timer;
	}

	interval(fn: () => void, ms: number): TimerHandle {
		if (this._disposed) return NOOP_TIMER;
		const timer = new ScopeTimer(fn, ms, true, this);
		this.timers.add(timer);
		return timer;
	}

	onDispose(fn: () => void): () => void {
		if (this._disposed) {
			fn();
			return () => {};
		}
		this.disposers.add(fn);
		return () => {
			this.disposers.delete(fn);
		};
	}

	dispose(): void {
		if (this._disposed) return;
		this._disposed = true;
		for (const timer of [...this.timers]) timer.clear();
		this.timers.clear();
		for (const dispose of [...this.disposers]) {
			try {
				dispose();
			} catch {
				// 释放顺序不影响其余资源。
			}
		}
		this.disposers.clear();
	}

	/** @internal */
	forget(timer: ScopeTimer): void {
		this.timers.delete(timer);
	}
}

export class RuntimeOwner {
	private readonly pi: SubscriptionApi;
	private readonly unsubscribes = new Set<() => void>();
	private factoryScope: SessionScope | null = null;
	private current: SessionScope | null = null;
	private _disposed = false;

	constructor(pi: ExtensionAPI) {
		this.pi = pi as unknown as SubscriptionApi;
	}

	on(event: string, handler: EventHandler): () => void {
		if (this._disposed) return () => {};
		const unsubscribe = this.pi.on(event, handler);
		const tracked = () => {
			if (!this.unsubscribes.delete(tracked)) return;
			try {
				unsubscribe();
			} catch {
				// 已失效的宿主退订函数忽略。
			}
		};
		this.unsubscribes.add(tracked);
		return tracked;
	}

	/** 工厂级资源域：跨会话保留，/reload 或 quit 时整层释放。 */
	factory(): SessionScope {
		if (!this.factoryScope || this.factoryScope.disposed) {
			this.factoryScope = new SessionScope();
		}
		return this.factoryScope;
	}

	session(): SessionScope {
		if (this.current && !this.current.disposed) return this.current;
		this.current = new SessionScope();
		return this.current;
	}

	/** session_start：旧会话若有残留先清掉，再开新 scope。 */
	beginSession(): SessionScope {
		if (this.current && !this.current.disposed) this.current.dispose();
		return this.session();
	}

	/** session_shutdown：清理当前会话；reload/quit 时整层释放。 */
	endSession(reason: ShutdownReason): void {
		const scope = this.current;
		this.current = null;
		scope?.dispose();
		if (reason === "reload" || reason === "quit") this.disposeAll();
	}

	disposeAll(): void {
		if (this._disposed) return;
		this._disposed = true;
		this.factoryScope?.dispose();
		this.factoryScope = null;
		this.current?.dispose();
		this.current = null;
		for (const unsubscribe of [...this.unsubscribes]) unsubscribe();
		this.unsubscribes.clear();
	}

	stats(): RuntimeStats {
		const live = Boolean(this.current && !this.current.disposed);
		return {
			subscriptions: this.unsubscribes.size,
			activeSession: live,
			timers: live ? this.current!.size : 0,
		};
	}
}

/** index.ts 启动时安装；模块通过 runtimeOwner() 取用。 */
export function installRuntimeOwner(pi: ExtensionAPI): RuntimeOwner {
	const owner = new RuntimeOwner(pi);
	(globalThis as Record<PropertyKey, unknown>)[RUNTIME_OWNER_SLOT] = owner;
	return owner;
}

/**
 * 取当前已安装的 owner；未安装（单测直接调模块、或子模块先加载）时
 * 退回进程内降级实例，保证模块初始化不抛。
 */
export function runtimeOwner(): RuntimeOwner {
	const host = globalThis as Record<PropertyKey, unknown>;
	const existing = host[RUNTIME_OWNER_SLOT] as RuntimeOwner | undefined;
	if (existing) return existing;
	const fallback = new RuntimeOwner({ on: () => () => {} } as unknown as ExtensionAPI);
	host[RUNTIME_OWNER_SLOT] = fallback;
	return fallback;
}
