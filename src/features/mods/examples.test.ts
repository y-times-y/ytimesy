import { describe, expect, it } from "vitest";
import { MOD_SLOT_TYPES } from "#/domain/mod-manifest";
import { loadMod } from "#/domain/mod-registry";
import { EXAMPLE_MODS } from "./examples";
import { PART_EXAMPLE_MODS } from "./part-examples";

describe("the example mods", () => {
	it("ships between six and twenty, with unique ids", () => {
		expect(EXAMPLE_MODS.length).toBeGreaterThanOrEqual(6);
		expect(EXAMPLE_MODS.length).toBeLessThanOrEqual(20);
		expect(new Set(EXAMPLE_MODS.map((example) => example.id)).size).toBe(
			EXAMPLE_MODS.length,
		);
	});
	for (const example of EXAMPLE_MODS)
		it(`${example.id} loads with a valid manifest and every file it names`, () => {
			const loaded = loadMod({ folder: example.id, files: example.files });
			expect(loaded, JSON.stringify(loaded)).toMatchObject({ ok: true });
			expect(example.line.length).toBeLessThanOrEqual(70);
		});
	it("covers every slot type between them (parts in the part examples)", () => {
		const types = new Set(
			[...EXAMPLE_MODS, ...PART_EXAMPLE_MODS].flatMap((example) => {
				const loaded = loadMod({ folder: example.id, files: example.files });
				return loaded?.ok ? loaded.manifest.slots.map((slot) => slot.type) : [];
			}),
		);
		// A background is a person's own look, not something to add as is.
		const withoutExample = new Set<string>(["background"]);
		expect([...types].sort()).toEqual(
			MOD_SLOT_TYPES.filter((type) => !withoutExample.has(type)).sort(),
		);
	});
});
