import assert from "node:assert/strict";
import test from "node:test";
import { config, normalizeConfig, setConfig } from "../extensions/config/config.ts";
import {
	registerPublicToolRendererSpike,
	resolveCcstyleToolRenderers,
} from "../extensions/renderer/default-mode.ts";
import { WriteExecutionMetadataStore } from "../extensions/renderer/tool/diff/write-execution.ts";

function captureResolver(): any {
	let resolver: any;
	const pi = {
		registerToolRenderer: (value: any) => {
			resolver = value;
		},
	} as any;
	registerPublicToolRendererSpike(pi, new WriteExecutionMetadataStore());
	assert.equal(typeof resolver, "function");
	return resolver;
}

function withMode<T>(mode: "on" | "compact" | "off", fn: () => T): T {
	const previous = config;
	setConfig(normalizeConfig({ ...config, mode }));
	try {
		return fn();
	} finally {
		setConfig(previous);
	}
}

test("public renderer resolver serves every tool", () => {
	const resolver = captureResolver();
	const sentinel = { renderShell: "default" as const };
	withMode("on", () => {
		const renderers = resolver("bash", () => sentinel);
		assert.notEqual(renderers, sentinel);
		assert.equal(renderers.renderShell, "self");
		assert.equal(typeof renderers.renderCall, "function");
		assert.equal(typeof renderers.renderResult, "function");
		assert.notEqual(
			resolver("read", () => sentinel),
			sentinel,
		);
	});
});

test("resolveCcstyleToolRenderers wraps unless mode off or excluded", () => {
	const sentinel = { renderShell: "default" as const };
	const store = new WriteExecutionMetadataStore();
	withMode("on", () => {
		const wrapped = resolveCcstyleToolRenderers("bash", () => sentinel, store);
		assert.notEqual(wrapped, sentinel);
		assert.equal(wrapped.renderShell, "self");
		assert.equal(typeof wrapped.renderCall, "function");
	});
	withMode("off", () => {
		assert.equal(
			resolveCcstyleToolRenderers("bash", () => sentinel, store),
			sentinel,
		);
	});
	const previous = config;
	setConfig(normalizeConfig({ ...previous, mode: "on", excludeRenderers: ["bash"] }));
	try {
		assert.equal(
			resolveCcstyleToolRenderers("bash", () => sentinel, store),
			sentinel,
		);
		assert.notEqual(
			resolveCcstyleToolRenderers("read", () => sentinel, store),
			sentinel,
		);
	} finally {
		setConfig(previous);
	}
});

test("public renderer resolver yields to native rendering when mode is off", () => {
	const resolver = captureResolver();
	const sentinel = { renderShell: "default" as const };
	withMode("off", () => {
		assert.equal(
			resolver("bash", () => sentinel),
			sentinel,
		);
	});
});
