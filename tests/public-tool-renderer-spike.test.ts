import assert from "node:assert/strict";
import test from "node:test";
import { config, normalizeConfig, setConfig } from "../extensions/config/config.ts";
import {
	PUBLIC_TOOL_RENDERER_ENV,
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

function withEnv<T>(fn: () => T): T {
	const previous = process.env[PUBLIC_TOOL_RENDERER_ENV];
	process.env[PUBLIC_TOOL_RENDERER_ENV] = "1";
	try {
		return fn();
	} finally {
		if (previous === undefined) delete process.env[PUBLIC_TOOL_RENDERER_ENV];
		else process.env[PUBLIC_TOOL_RENDERER_ENV] = previous;
	}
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

test("public renderer defaults to legacy inside the test runner", () => {
	const previous = process.env[PUBLIC_TOOL_RENDERER_ENV];
	delete process.env[PUBLIC_TOOL_RENDERER_ENV];
	try {
		const resolver = captureResolver();
		const sentinel = { renderShell: "default" as const };
		assert.equal(
			resolver("bash", () => sentinel),
			sentinel,
		);
	} finally {
		if (previous === undefined) delete process.env[PUBLIC_TOOL_RENDERER_ENV];
		else process.env[PUBLIC_TOOL_RENDERER_ENV] = previous;
	}
});

test("public renderer spike serves every tool when enabled", () => {
	withEnv(() => {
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
});

test("legacy env forces the old prototype path", () => {
	const previous = process.env.CCSTYLE_LEGACY_TOOL_RENDERER;
	process.env.CCSTYLE_LEGACY_TOOL_RENDERER = "1";
	try {
		const resolver = captureResolver();
		const sentinel = { renderShell: "default" as const };
		withMode("on", () => {
			assert.equal(
				resolver("bash", () => sentinel),
				sentinel,
			);
		});
	} finally {
		if (previous === undefined) delete process.env.CCSTYLE_LEGACY_TOOL_RENDERER;
		else process.env.CCSTYLE_LEGACY_TOOL_RENDERER = previous;
	}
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

test("public renderer spike yields to native rendering when mode is off", () => {
	withEnv(() => {
		const resolver = captureResolver();
		const sentinel = { renderShell: "default" as const };
		withMode("off", () => {
			assert.equal(
				resolver("bash", () => sentinel),
				sentinel,
			);
		});
	});
});
