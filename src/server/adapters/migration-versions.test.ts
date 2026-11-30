import fs from "node:fs";
import { expect, it } from "vitest";

/**
 * Each migration's version (the digits before "_") is the key the database
 * records it under: two files with one version make the second fail to apply
 * (duplicate key in schema_migrations) when they meet, as two branches did.
 */
it("gives every migration its own version", () => {
	const files = fs
		.readdirSync("supabase/migrations")
		.filter((name) => name.endsWith(".sql"));
	expect(files.length).toBeGreaterThan(10);
	const byVersion = new Map<string, string[]>();
	for (const file of files) {
		const version = file.split("_")[0] ?? file;
		expect(version, file).toMatch(/^\d{14}$/);
		byVersion.set(version, [...(byVersion.get(version) ?? []), file]);
	}
	const shared = [...byVersion.values()].filter((names) => names.length > 1);
	expect(shared).toEqual([]);
});
