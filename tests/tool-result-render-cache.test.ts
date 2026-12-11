import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expandedBodyComponent, insetComponent } from "../extensions/renderer/tool/result.ts";

function fakeComponent(initial: string[]) {
	let lines = initial;
	const component = {
		invalidated: 0,
		render: () => lines,
		set(next: string[]) {
			lines = next;
		},
		invalidate() {
			component.invalidated += 1;
		},
	};
	return component;
}

describe("insetComponent render cache", () => {
	it("reuses output while source unchanged", () => {
		const component = insetComponent(fakeComponent(["↳ hello"]));
		const first = component.render(20);
		const second = component.render(20);
		assert.equal(first, second);
	});

	it("recomputes when content changes", () => {
		const child = fakeComponent(["↳ hello"]);
		const component = insetComponent(child);
		const first = component.render(20);
		child.set(["↳ world"]);
		const second = component.render(20);
		assert.notEqual(first, second);
		assert.match(second[0] ?? "", /world/);
	});

	it("drops the cache on invalidate and forwards it", () => {
		const child = fakeComponent(["↳ hello"]);
		const component = insetComponent(child);
		const first = component.render(20);
		component.invalidate();
		const second = component.render(20);
		assert.notEqual(first, second);
		assert.equal(child.invalidated, 1);
	});

	it("keeps the cache per width", () => {
		const component = insetComponent(fakeComponent(["↳ hello"]));
		const narrow = component.render(30);
		const wide = component.render(31);
		assert.notEqual(narrow, wide);
		assert.equal(component.render(30), narrow);
	});
});

describe("expandedBodyComponent render cache", () => {
	it("reuses output while source unchanged", () => {
		const component = expandedBodyComponent(fakeComponent(["↳ hello"]));
		const first = component.render(20);
		const second = component.render(20);
		assert.equal(first, second);
	});

	it("recomputes when content changes", () => {
		const child = fakeComponent(["↳ hello"]);
		const component = expandedBodyComponent(child);
		component.render(20);
		child.set(["plain"]);
		const updated = component.render(20);
		assert.match(updated[0] ?? "", /plain/);
	});
});
