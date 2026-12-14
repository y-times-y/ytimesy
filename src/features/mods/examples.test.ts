import { describe, expect, it } from "vitest";
import { loadMod } from "#/domain/mod-registry";
import { EXAMPLE_MODS } from "./examples";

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
	it("covers every slot type between them", () => {
		const types = new Set(
			EXAMPLE_MODS.flatMap((example) => {
				const loaded = loadMod({ folder: example.id, files: example.files });
				return loaded?.ok ? loaded.manifest.slots.map((slot) => slot.type) : [];
			}),
		);
		expect([...types].sort()).toEqual([
			"composer.action",
			"composer.command",
			"message.action",
			"page",
			"panel.tab",
			"reply.block",
			"sidebar.section",
			"status.item",
			"theme",
		]);
	});
});
