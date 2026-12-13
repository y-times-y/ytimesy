import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A resource id names one resource in an infrastructure stack. Two
 * declarations with the same id fail the production plan
 * (DuplicateLogicalIdError), and nothing can be deployed. This catches it in
 * review, without any cloud credentials.
 */
const folder = join(import.meta.dirname, "..", "infra", "alchemy");
const declaration = /yield\*\s+((?:[A-Za-z0-9]+\.)+[A-Za-z0-9]+)\(\s*([`"])([^`"]+)\2/g;

export function declaredIds(source: string): { kind: string; id: string }[] {
	return [...source.matchAll(declaration)].map((match) => ({
		kind: match[1] ?? "",
		// A template id such as WorkspaceHostRoute${slot.slot} stands for one id per slot.
		id: (match[3] ?? "").replace(/\$\{[^}]*\}/g, "*"),
	}));
}

describe("infrastructure stack ids", () => {
	it("finds a repeated id", () => {
		const ids = declaredIds(
			'yield* Cloudflare.D1.Database("A", {}); yield* Cloudflare.R2.Bucket(\n"A", {})',
		);
		expect(ids.map((entry) => entry.id)).toEqual(["A", "A"]);
	});

	for (const file of readdirSync(folder).filter((name) => name.endsWith(".run.ts"))) {
		it(`${file} declares every resource id once`, () => {
			const ids = declaredIds(readFileSync(join(folder, file), "utf8")).map(
				(entry) => entry.id,
			);
			expect(ids.length).toBeGreaterThan(0);
			const repeated = ids.filter((id, at) => ids.indexOf(id) !== at);
			expect(repeated).toEqual([]);
		});
	}
});
