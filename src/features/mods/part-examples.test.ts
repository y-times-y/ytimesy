import { describe, expect, it } from "vitest";
import { PART_KINDS } from "#/domain/mod-parts";
import { loadMod } from "#/domain/mod-registry";
import { PART_EXAMPLE_MODS } from "./part-examples";

describe("the example mods that draw a part", () => {
	for (const example of PART_EXAMPLE_MODS)
		it(`${example.id} loads with a valid manifest and every file it names`, () => {
			const loaded = loadMod({ folder: example.id, files: example.files });
			expect(loaded, JSON.stringify(loaded)).toMatchObject({ ok: true });
			expect(example.line.length).toBeLessThanOrEqual(70);
		});

	it("cover every part, and decorate as well as replace", () => {
		const slots = PART_EXAMPLE_MODS.flatMap((example) => {
			const loaded = loadMod({ folder: example.id, files: example.files });
			return loaded?.ok ? loaded.manifest.slots : [];
		});
		const parts = slots.flatMap((slot) => (slot.type === "part" ? [slot] : []));
		expect([...new Set(parts.map((slot) => slot.part))].sort()).toEqual(
			[...PART_KINDS].sort(),
		);
		expect(new Set(parts.map((slot) => slot.mode))).toEqual(
			new Set(["replace", "decorate"]),
		);
	});

	it("use only the public API and load nothing from the web", () => {
		for (const example of PART_EXAMPLE_MODS)
			for (const [path, text] of Object.entries(example.files)) {
				expect(text, `${example.id}/${path}`).not.toMatch(/https?:\/\//);
				expect(text, `${example.id}/${path}`).not.toMatch(
					/\b(fetch|XMLHttpRequest|parent\.|top\.)\s*[(.]/,
				);
			}
	});
});
