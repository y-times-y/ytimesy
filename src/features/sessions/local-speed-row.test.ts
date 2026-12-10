import fs from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => fs.readFileSync(file, "utf8");

describe("the Speed row for a model on this computer", () => {
	it("is offered by the picker when the model lists a speed (the picker used to hide it for every computer model)", () => {
		const source = read("src/features/sessions/harness-picker.tsx");
		expect(source).not.toMatch(/localOnly \? undefined : onSpeedChange/);
		expect(source).toMatch(/onSpeedChange\s*\?\s*\(next\) =>/);
	});
	it("follows the model being browsed, so a Codex model's Speed shows while Claude is chosen", () => {
		const source = read("src/features/sessions/harness-picker.tsx");
		expect(source).toMatch(/const settingsModel = browsedModel \?\? model/);
		expect(source).toMatch(/model=\{settingsModel \?\? model\}/);
	});
	it("only sends a speed the chosen model lists", () => {
		const source = read("src/features/sessions/session-launcher.tsx");
		expect(source).toMatch(
			/speed\s*&&\s*selectedModel\?\.speeds\?\.some\(\s*\(option\) => option\.id === speed,?\s*\)/,
		);
	});
});
