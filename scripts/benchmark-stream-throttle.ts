/**
 * 流式节流基准：用合成时钟模拟 1 秒输入，统计下游 `updateContent()` 实际渲染次数。
 * 这是调用次数，不是真实终端 FPS。
 *
 * 运行：node --experimental-strip-types scripts/benchmark-stream-throttle.ts
 */
import { AssistantMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { config } from "../extensions/config/config.ts";
import {
	_setStreamThrottleClock,
	_setStreamThrottleEnabledForTests,
	installStreamThrottle,
} from "../extensions/renderer/stream-throttle.ts";

initTheme("dark");

function message(text: string, timestamp = 1): any {
	return { role: "assistant", timestamp, content: [{ type: "text", text }] };
}

function countRenders(intervalMs: number): { inputs: number; renders: number } {
	let clock = 0;
	_setStreamThrottleClock(() => clock);
	const component: any = new AssistantMessageComponent(message("frame-0"), true);
	let rendered = 0;
	let lastText = "";
	const push = (text: string, streaming: boolean) => {
		component.updateContent(message(text, streaming ? 1 : 2), streaming);
		const current = component.lastMessage.content[0].text as string;
		if (current !== lastText) {
			lastText = current;
			rendered += 1;
		}
	};
	const inputs = Math.floor(1000 / intervalMs);
	for (let index = 0; index < inputs; index++) {
		clock = index * intervalMs;
		push(`frame-${index}`, true);
	}
	push("final", false);
	return { inputs, renders: rendered };
}

const previous = config.streamThrottleMs;
config.streamThrottleMs = 100;
_setStreamThrottleEnabledForTests(true);
const throttle = installStreamThrottle();
try {
	console.log("streamThrottleMs = 100, synthetic 1s stream (counts downstream renders)");
	for (const interval of [40, 16, 10, 5, 2]) {
		const { inputs, renders } = countRenders(interval);
		console.log(
			`  input ${String(interval).padStart(2)}ms: ${String(inputs).padStart(3)} updates -> ${String(renders).padStart(3)} renders`,
		);
	}
} finally {
	throttle.dispose();
	_setStreamThrottleClock(null);
	_setStreamThrottleEnabledForTests(false);
	config.streamThrottleMs = previous;
}
