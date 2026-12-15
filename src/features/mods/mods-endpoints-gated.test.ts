import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Every customization endpoint answers 404 while the flag is off: each server function checks the gate first. */
describe("the mods endpoints", () => {
	const dir = import.meta.dirname;
	const files = readdirSync(dir).filter((name) => name.endsWith(".fn.ts"));

	it("include the part choices", () => {
		expect(files).toContain("part-choices.fn.ts");
	});

	for (const file of files)
		it(`${file}: each server function but the flag's own read needs the flag`, () => {
			const text = readFileSync(join(dir, file), "utf8");
			const functions = text
				.split(/export const /)
				.slice(1)
				.filter((part) => part.includes("createServerFn"));
			for (const fn of functions) {
				const name = fn.slice(0, fn.indexOf(" "));
				if (name === "readCustomizationFlagFn") continue;
				expect(fn, name).toContain("requireCustomization(");
			}
		});
});
