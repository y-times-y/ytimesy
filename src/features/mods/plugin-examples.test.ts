import { describe, expect, it } from "vitest";
import { parseModManifest } from "#/domain/mod-manifest";
import { PLUGIN_EXAMPLES } from "./plugin-examples";

describe("the example plugins", () => {
	it("ships two or three", () => {
		expect(PLUGIN_EXAMPLES.length).toBeGreaterThanOrEqual(2);
		expect(PLUGIN_EXAMPLES.length).toBeLessThanOrEqual(3);
	});
	for (const example of PLUGIN_EXAMPLES)
		it(`${example.id} is a valid full-access plugin with its Node file`, () => {
			const parsed = parseModManifest(
				JSON.parse(example.files["mod.json"] ?? ""),
			);
			expect(parsed.ok && parsed.manifest.kind).toBe("plugin");
			expect(example.files["plugin.js"]).toContain("exports.activate");
			expect(
				() =>
					new Function("require", "exports", example.files["plugin.js"] ?? ""),
			).not.toThrow();
		});
});
