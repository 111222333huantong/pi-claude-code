/**
 * 上游漂移巡检：按 PATCH_BETS 的 source 抓上游 pi 源码，哈希对比基线。
 *
 * 用法：
 * - node --experimental-strip-types scripts/check-upstream-drift.ts
 *   → 取 npm 最新 @earendil-works/pi-coding-agent 版本对应 tag，与基线比对
 * - --ref v1.10.0：指定上游 tag
 * - --update：按当前 ref 重写 scripts/upstream-drift-baseline.json
 *
 * 退出码：0 无漂移；1 有文件变更；2 用法/基线错误；3 网络或上游文件抓取失败。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PATCH_BETS, type PatchBet } from "../extensions/compat/pi-internals.ts";

export const PI_REPO = "earendil-works/pi";
export const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE_PATH = join(ROOT, "scripts/upstream-drift-baseline.json");
const FETCH_TIMEOUT_MS = 15_000;

export type SourceSpec = {
	paths: string[];
	unresolved: string[];
};

export type BetFile = {
	path: string;
	features: string[];
};

type Baseline = {
	ref: string;
	generatedAt: string;
	files: Record<string, string>;
};

const SOURCE_FILE_RE = /(?:^|\s)((?:packages\/[\w./-]+|[\w.-]+)\.ts)(?=$|\s)/;

/** 把 PATCH_BETS.source 拆成仓库相对路径；`+ 同目录文件.ts` 沿用上一路径目录。 */
export function extractSourceFiles(source: string): SourceSpec {
	const paths: string[] = [];
	const unresolved: string[] = [];
	let lastDir = "";
	for (const raw of source.split("+")) {
		const token = raw.trim();
		if (!token) continue;
		const match = SOURCE_FILE_RE.exec(token);
		if (!match) {
			unresolved.push(token);
			continue;
		}
		let file = match[1]!;
		if (!file.startsWith("packages/")) {
			if (!lastDir) {
				unresolved.push(token);
				continue;
			}
			file = `${lastDir}/${file}`;
		}
		lastDir = dirname(file);
		if (!paths.includes(file)) paths.push(file);
	}
	return { paths, unresolved };
}

/** 汇总全部押注依赖的上游文件与「只能人工复查」的条目。 */
export function collectBetFiles(bets: readonly PatchBet[] = PATCH_BETS): {
	files: BetFile[];
	unresolved: string[];
} {
	const byPath = new Map<string, string[]>();
	const unresolved: string[] = [];
	for (const bet of bets) {
		const spec = extractSourceFiles(bet.source);
		for (const path of spec.paths) {
			const features = byPath.get(path) ?? [];
			if (!features.includes(bet.feature)) features.push(bet.feature);
			byPath.set(path, features);
		}
		for (const entry of spec.unresolved) unresolved.push(`${bet.feature}: ${entry}`);
	}
	return {
		files: [...byPath.entries()].map(([path, features]) => ({ path, features })),
		unresolved,
	};
}

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

async function resolveLatestRef(): Promise<string> {
	const url = `https://registry.npmjs.org/${encodeURIComponent(PI_PACKAGE)}/latest`;
	const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`npm registry HTTP ${response.status}`);
	const body = (await response.json()) as { version?: string };
	if (!body.version) throw new Error("npm registry 响应缺少 version");
	return `v${body.version}`;
}

async function fetchUpstream(path: string, ref: string): Promise<string> {
	const url = `https://raw.githubusercontent.com/${PI_REPO}/${ref}/${path}`;
	const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return await response.text();
}

const USAGE = `用法：node --experimental-strip-types scripts/check-upstream-drift.ts [--ref <tag>] [--update]

  --ref <tag>  指定上游 pi tag（默认取 npm 最新 @earendil-works/pi-coding-agent）
  --update     按当前 ref 重写 scripts/upstream-drift-baseline.json
`;

async function main(): Promise<number> {
	const argv = process.argv.slice(2);
	if (argv.includes("--help") || argv.includes("-h")) {
		console.log(USAGE);
		return 0;
	}
	let ref: string | undefined;
	const refIndex = argv.indexOf("--ref");
	if (refIndex !== -1) {
		ref = argv[refIndex + 1];
		if (!ref || ref.startsWith("--")) {
			console.error("--ref 需要一个 tag，例如 --ref v1.10.0");
			return 2;
		}
	}
	const update = argv.includes("--update");

	let baseline: Baseline | undefined;
	if (!update) {
		if (!existsSync(BASELINE_PATH)) {
			console.error("缺少基线 scripts/upstream-drift-baseline.json；先运行 npm run drift:update");
			return 2;
		}
		baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Baseline;
	}

	const { files, unresolved } = collectBetFiles();
	if (files.length === 0) {
		console.error("PATCH_BETS 里没有可定位的上游文件");
		return 2;
	}

	if (!ref) {
		try {
			ref = await resolveLatestRef();
		} catch (error) {
			console.error(`无法解析 npm 最新版本：${(error as Error).message}`);
			return 3;
		}
	}

	const fetched = await Promise.all(
		files.map(async (file) => {
			try {
				const text = await fetchUpstream(file.path, ref!);
				return { ...file, sha: sha256(text), error: undefined as string | undefined };
			} catch (error) {
				return { ...file, sha: undefined as string | undefined, error: (error as Error).message };
			}
		}),
	);
	const failed = fetched.filter((entry) => entry.error !== undefined);
	if (failed.length > 0) {
		for (const entry of failed) console.error(`FAILED ${entry.path}: ${entry.error}`);
		return 3;
	}

	if (update) {
		const next: Baseline = {
			ref,
			generatedAt: new Date().toISOString(),
			files: Object.fromEntries(fetched.map((entry) => [entry.path, entry.sha!])),
		};
		writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, "\t")}\n`);
		console.log(`基线已更新：${ref}，${fetched.length} 个文件`);
		return 0;
	}

	console.log(`上游 ref：${ref}（基线 ${baseline!.ref}）`);
	const drifted = fetched.filter((entry) => baseline!.files[entry.path] !== entry.sha);
	for (const entry of fetched) {
		const changed = baseline!.files[entry.path] !== entry.sha;
		console.log(
			`  ${changed ? "CHANGED" : "ok     "}  ${entry.path}  [${entry.features.join(", ")}]`,
		);
	}
	for (const entry of unresolved) console.log(`  MANUAL   ${entry}`);

	if (drifted.length > 0) {
		console.log(
			`\n${drifted.length} 个押注文件有变更；升级 pi 前按 PATCH_BETS 的 depends 逐条复查。`,
		);
		console.log("确认兼容后运行 npm run drift:update 刷新基线。");
		return 1;
	}
	if (ref !== baseline!.ref) {
		console.log("\n上游版本已变但押注文件哈希未变；真机确认后运行 npm run drift:update 刷新基线。");
	}
	return 0;
}

const isMain =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
	main()
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			console.error(error);
			process.exitCode = 3;
		});
}
