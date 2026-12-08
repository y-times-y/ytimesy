import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The workspace page's first load must not statically reach the panels that
// open on demand (Memory page, Files, Canvas, Terminal, Diff, usage settings).
// They load with `import()` so their code stays out of the first-load chunks
// (see scripts/bundle-budget.json and `pnpm check:bundle`).
const SRC = resolve(import.meta.dirname, "../src");
const ENTRY = resolve(SRC, "features/workspace/workspace-home.tsx");

const LAZY = [
	"features/workspace/memory-page-view.tsx",
	"features/workspace/memory-inspector.tsx",
	"features/workspace/memory-graph-page.tsx",
	"features/workspace/files-inspector.tsx",
	"features/workspace/diff-inspector.tsx",
	"features/workspace/terminal-inspector.tsx",
	"features/workspace/local-terminal-inspector.tsx",
	"features/workspace/infrastructure-usage.tsx",
	"features/workspace/environment-settings.tsx",
	"features/workspace/project-settings.tsx",
	"features/canvas/canvas-inspector.tsx",
	"features/canvas/canvas-stage.tsx",
].map((path) => resolve(SRC, path));

function resolveModule(from: string, specifier: string): string | null {
	const base = specifier.startsWith("#/")
		? resolve(SRC, specifier.slice(2))
		: specifier.startsWith(".")
			? resolve(dirname(from), specifier)
			: null;
	if (!base) return null;
	for (const candidate of [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		resolve(base, "index.ts"),
		resolve(base, "index.tsx"),
	])
		if (/\.(tsx?)$/.test(candidate) && existsSync(candidate)) return candidate;
	return null;
}

/** Every module reachable through static (non-type, non-dynamic) imports, with one path to it. */
function staticGraph(entry: string) {
	const parent = new Map<string, string | null>([[entry, null]]);
	const queue = [entry];
	const importPattern =
		/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/g;
	while (queue.length > 0) {
		const file = queue.shift() as string;
		const source = readFileSync(file, "utf8");
		for (const match of source.matchAll(importPattern)) {
			const target = resolveModule(file, match[1] as string);
			if (!target || parent.has(target)) continue;
			parent.set(target, file);
			queue.push(target);
		}
	}
	return parent;
}

describe("the workspace page's first load", () => {
	const graph = staticGraph(ENTRY);

	it("reads the entry and its static imports", () => {
		expect(graph.size).toBeGreaterThan(50);
	});

	it.each(LAZY)("does not statically import %s", (lazy) => {
		const chain: string[] = [];
		for (
			let at: string | null | undefined = graph.has(lazy) ? lazy : null;
			at;
			at = graph.get(at)
		)
			chain.unshift(at.replace(`${SRC}/`, ""));
		expect(chain).toEqual([]);
	});
});
