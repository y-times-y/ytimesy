import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildLightScheme,
	LIGHT_SCHEME_PATH,
} from "../scripts/generate-light-scheme";

describe("the built-in light look", () => {
	it("is current with the app's CSS (pnpm generate:light-scheme)", () => {
		expect(readFileSync(LIGHT_SCHEME_PATH, "utf8")).toBe(buildLightScheme());
	});

	it("applies only under the light scheme", () => {
		const sheet = readFileSync(LIGHT_SCHEME_PATH, "utf8");
		const rules = sheet
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.split("\n")
			.filter((line) => line.includes("{") && !line.startsWith("@"));
		expect(rules.length).toBeGreaterThan(100);
		for (const rule of rules)
			expect(rule, rule).toMatch(
				/^(:where\()?(html|:root|\.dark)\[data-app-scheme="light"\]/,
			);
	});
});
