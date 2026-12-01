import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
const IMPORT =
	/(?:import|export)\s[^"';]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

function resolveImport(from: string, specifier: string) {
	const base = specifier.startsWith("#/")
		? join(root, "src", specifier.slice(2))
		: specifier.startsWith(".")
			? resolve(dirname(from), specifier)
			: null;
	if (!base) return null;
	for (const extension of EXTENSIONS) {
		const candidate = base + extension;
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

/** Every source file reachable from `entry`, and the path that reached each. */
function reachable(entry: string) {
	const via = new Map<string, string | null>([[entry, null]]);
	const queue = [entry];
	const specifiers = new Map<string, string[]>();
	while (queue.length) {
		const file = queue.shift() as string;
		const source = readFileSync(file, "utf8");
		const found: string[] = [];
		for (const match of source.matchAll(IMPORT)) {
			const specifier = match[1] ?? match[2] ?? match[3];
			found.push(specifier);
			const next = resolveImport(file, specifier);
			if (next && !via.has(next)) {
				via.set(next, file);
				queue.push(next);
			}
		}
		specifiers.set(file, found);
	}
	return { via, specifiers };
}

it("reaches no cloudflare:workers import from the Node entry", () => {
	const { via, specifiers } = reachable(join(root, "src/server-node.ts"));
	const offenders = [...specifiers]
		.filter(([, found]) => found.includes("cloudflare:workers"))
		.map(([file]) => {
			const chain: string[] = [];
			for (let at: string | null = file; at; at = via.get(at) ?? null)
				chain.unshift(at.replace(`${root}/`, ""));
			return chain.join(" -> ");
		});
	expect(offenders).toEqual([]);
	// The walk is real: it reached the app's server entry and the origin.
	expect(via.size).toBeGreaterThan(200);
});

it("reaches the other Workers-only specifiers only through the Node build's mapping", () => {
	const { specifiers } = reachable(join(root, "src/server-node.ts"));
	const workersOnly = new Set<string>();
	for (const found of specifiers.values())
		for (const specifier of found)
			if (specifier.startsWith("cloudflare:")) workersOnly.add(specifier);
	// vite.config.ts maps cloudflare:sockets to src/server/node/cloudflare-sockets.ts.
	expect([...workersOnly].sort()).toEqual(["cloudflare:sockets"]);
	expect(readFileSync(join(root, "vite.config.ts"), "utf8")).toContain(
		'"cloudflare:sockets": resolve("src/server/node/cloudflare-sockets.ts")',
	);
});

it("ships no cloudflare:workers in a built Node origin, when one is built", () => {
	const output = join(root, ".output/server");
	if (!existsSync(output)) return;
	const walk = (directory: string): string[] =>
		readdirSync(directory).flatMap((name) => {
			const path = join(directory, name);
			return statSync(path).isDirectory() ? walk(path) : [path];
		});
	for (const file of walk(output).filter((path) => /\.m?js$/.test(path)))
		expect(readFileSync(file, "utf8"), file).not.toContain(
			"cloudflare:workers",
		);
});
