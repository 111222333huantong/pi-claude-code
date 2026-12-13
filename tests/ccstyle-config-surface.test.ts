import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_CONFIG, DEPRECATED_CONFIG_KEYS } from "../extensions/config/config.ts";
import { PANEL_VISIBLE_KEYS } from "../extensions/config/panel.ts";

const STATUSLINE_TOGGLE = "enableStatusline";
const configKeys = Object.keys(DEFAULT_CONFIG) as Array<keyof typeof DEFAULT_CONFIG>;
const docs = readFileSync(new URL("../docs/CONFIG.md", import.meta.url), "utf8");

test("panel whitelist stays at 20 items and every key exists", () => {
	assert.equal(PANEL_VISIBLE_KEYS.size, 20);
	for (const key of PANEL_VISIBLE_KEYS) {
		if (key === STATUSLINE_TOGGLE) continue;
		assert.ok(key in DEFAULT_CONFIG, `${key} missing from DEFAULT_CONFIG`);
	}
});

test("panel-visible keys are not in the hidden set", () => {
	for (const key of PANEL_VISIBLE_KEYS) {
		if (key === STATUSLINE_TOGGLE) continue;
		assert.equal(DEPRECATED_CONFIG_KEYS.has(key as keyof typeof DEFAULT_CONFIG), false, key);
	}
});

test("every hidden key is a real config key", () => {
	for (const key of DEPRECATED_CONFIG_KEYS) assert.ok(key in DEFAULT_CONFIG, key);
});

test("docs/CONFIG.md covers every config key", () => {
	for (const key of configKeys) assert.ok(docs.includes(`\`${key}\``), key);
});

test("docs/CONFIG.md covers every panel-visible key", () => {
	for (const key of PANEL_VISIBLE_KEYS) assert.ok(docs.includes(`\`${key}\``), key);
});
