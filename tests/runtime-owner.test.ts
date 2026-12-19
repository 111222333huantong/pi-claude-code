import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	installRuntimeOwner,
	RuntimeOwner,
	runtimeOwner,
	SessionScope,
} from "../extensions/runtime/owner.ts";

type Handler = (event: any, ctx: any) => unknown;

class FakePi {
	readonly handlers = new Map<string, Set<Handler>>();

	on(event: string, handler: Handler): () => void {
		const set = this.handlers.get(event) ?? new Set<Handler>();
		set.add(handler);
		this.handlers.set(event, set);
		return () => {
			set.delete(handler);
		};
	}

	count(event: string): number {
		return this.handlers.get(event)?.size ?? 0;
	}
}

function fakePi(): { api: ExtensionAPI; fake: FakePi } {
	const fake = new FakePi();
	return { api: fake as unknown as ExtensionAPI, fake };
}

const tick = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("on: 转发订阅、返回退订函数、统计归零", () => {
	const { api, fake } = fakePi();
	const owner = new RuntimeOwner(api);
	const off = owner.on("session_start", () => {});
	assert.equal(fake.count("session_start"), 1);
	assert.equal(owner.stats().subscriptions, 1);
	off();
	assert.equal(fake.count("session_start"), 0);
	assert.equal(owner.stats().subscriptions, 0);
	off();
});

test("endSession(new): 只清当前会话 timer，工厂订阅保留", async () => {
	const { api, fake } = fakePi();
	const owner = new RuntimeOwner(api);
	owner.on("message_end", () => {});
	const fired: string[] = [];
	const scope = owner.session();
	scope.timer(() => fired.push("timeout"), 60_000);
	scope.interval(() => fired.push("interval"), 60_000);
	assert.equal(owner.stats().timers, 2);

	owner.endSession("new");
	assert.equal(scope.disposed, true);
	assert.equal(owner.stats().timers, 0);
	assert.equal(fake.count("message_end"), 1);
	await tick();
	assert.deepEqual(fired, []);
});

test("endSession(reload): 整层释放并退订全部工厂订阅", () => {
	const { api, fake } = fakePi();
	const owner = new RuntimeOwner(api);
	owner.on("session_start", () => {});
	owner.on("message_update", () => {});
	owner.session();
	assert.equal(owner.stats().subscriptions, 2);

	owner.endSession("reload");
	assert.equal(owner.stats().subscriptions, 0);
	assert.equal(owner.stats().activeSession, false);
	assert.equal(fake.count("session_start"), 0);
	assert.equal(fake.count("message_update"), 0);
});

test("beginSession: 新会话替换旧 scope", () => {
	const { api } = fakePi();
	const owner = new RuntimeOwner(api);
	const first = owner.session();
	first.timer(() => {}, 60_000);
	const second = owner.beginSession();
	assert.notEqual(first, second);
	assert.equal(first.disposed, true);
	assert.equal(second.disposed, false);
});

test("Scope: timer 单次触发后自动移出，回调异常不外溢", async () => {
	const scope = new SessionScope();
	scope.timer(() => {
		throw new Error("boom");
	}, 0);
	assert.equal(scope.size, 1);
	await tick(40);
	assert.equal(scope.size, 0);
});

test("Scope: onDispose 释放一次，已释放后注册立即执行", () => {
	const scope = new SessionScope();
	let calls = 0;
	const off = scope.onDispose(() => {
		calls += 1;
	});
	off();
	scope.onDispose(() => {
		calls += 1;
	});
	scope.dispose();
	scope.dispose();
	assert.equal(calls, 1);
	assert.equal(scope.disposed, true);
	let late = 0;
	scope.onDispose(() => {
		late += 1;
	});
	assert.equal(late, 1);
	const handle = scope.timer(() => {}, 10);
	assert.equal(handle.active, false);
});

test("installRuntimeOwner: 安装后 runtimeOwner() 返回同一实例", () => {
	const { api } = fakePi();
	const installed = installRuntimeOwner(api);
	assert.equal(runtimeOwner(), installed);
});

test("factory scope: 跨会话保留，reload 时释放", () => {
	const { api } = fakePi();
	const owner = new RuntimeOwner(api);
	const factoryScope = owner.factory();
	factoryScope.timer(() => {}, 60_000);

	owner.endSession("new");
	assert.equal(factoryScope.disposed, false);
	assert.equal(owner.factory(), factoryScope);

	owner.endSession("reload");
	assert.equal(factoryScope.disposed, true);
});
