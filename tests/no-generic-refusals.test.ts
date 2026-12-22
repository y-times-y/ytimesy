import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No refusal the person or an agent reads may be a bare "no" (the owner's bug
 * of 2026-12-14: "No model is connected for this person" and "Threads cannot
 * be run here" while the computer ran threads fine). Every one names its
 * reason: a plan's usage limit with its reset (route-unavailable.ts), a login
 * that expired with how to reconnect, no login at all, or what is missing.
 * This scans the shipped sources' string literals for the generic phrases.
 */
const ROOT = join(import.meta.dirname, "..");
const SOURCES = ["src", "packages/desktop/src"];
const GENERIC: readonly RegExp[] = [
	/No model is connected/i,
	/cannot be run here/i,
	/\bis not available here\./i,
	/\bhas no model to run on\b/i,
];

function files(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (name === "node_modules" || name.startsWith(".")) return [];
		if (statSync(path).isDirectory()) return files(path);
		return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)
			? [path]
			: [];
	});
}

/** The code lines of a source file: comment lines and block comments left out. */
function codeLines(source: string): string[] {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.split("\n")
		.filter((line) => !/^\s*\/\//.test(line));
}

describe("refusals name their reason", () => {
	it("no shipped string says a generic 'no model' or 'cannot run here'", () => {
		const found: string[] = [];
		for (const base of SOURCES)
			for (const file of files(join(ROOT, base)))
				for (const text of codeLines(readFileSync(file, "utf8")))
					for (const pattern of GENERIC)
						if (pattern.test(text))
							found.push(
								`${relative(ROOT, file)}: ${text.trim().slice(0, 140)}`,
							);
		expect(found).toEqual([]);
	});

	it("the scan reads code and skips comments (it is not vacuous)", () => {
		const lines = codeLines(
			'const a = "Threads cannot be run here.";\n// No model is connected\n/* No model is connected */',
		);
		expect(lines.filter((line) => GENERIC.some((p) => p.test(line)))).toEqual([
			'const a = "Threads cannot be run here.";',
		]);
	});
});
