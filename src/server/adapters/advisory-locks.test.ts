import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ADVISORY_LOCKS } from "./advisory-locks";

function sources(directory: string): string[] {
	return readdirSync(directory).flatMap((name) => {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)
			? [path]
			: [];
	});
}

it("gives every advisory lock its own key: two jobs sharing one would block each other", () => {
	const keys = Object.values(ADVISORY_LOCKS);
	expect(new Set(keys).size).toBe(keys.length);
});

it("uses no raw advisory-lock number anywhere in the server: every key is named in advisory-locks.ts", () => {
	const raw: string[] = [];
	for (const file of sources("src/server")) {
		if (file.endsWith("advisory-locks.ts")) continue;
		const text = readFileSync(file, "utf8");
		// pg_advisory_xact_lock(81738420), pg_try_advisory_xact_lock(81738419), and the like.
		for (const match of text.matchAll(
			/pg_(?:try_)?advisory(?:_xact)?_lock\(\s*(\d{4,})\s*\)/g,
		))
			raw.push(`${file}: ${match[1]}`);
		for (const match of text.matchAll(/\b[A-Z_]*LOCK[A-Z_]*\s*=\s*(\d{6,})\b/g))
			raw.push(`${file}: ${match[1]}`);
	}
	expect(raw).toEqual([]);
});
