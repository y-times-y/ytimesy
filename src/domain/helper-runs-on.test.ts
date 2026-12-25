import { describe, expect, it } from "vitest";
import { helperRunsOn, namedModel } from "./helper-runs-on";

describe("what a helper runs on, as its card says it", () => {
	it.each([
		["gpt-6-luna", "low", "GPT-6 Luna · Low"],
		["claude-code/claude-opus-5-5", "xhigh", "Claude Opus 5.5 · Extra high"],
		["local/claude-code/claude-haiku-4-5", "high", "Claude Haiku 4.5 · High"],
		["local/codex/gpt-6-luna", undefined, "GPT-6 Luna"],
		[
			"api/6c1f6a52-4f1e-4d1b-9a7e-3f2d9b1c0a11/anthropic%2Fclaude-opus-5.5",
			"high",
			"Claude Opus 5.5 · High",
		],
	])("%s at %s is %s", (model, reasoning, shown) => {
		expect(helperRunsOn({ listedModelId: model, reasoning })).toBe(shown);
	});
	it("says nothing of a helper whose model is not known", () => {
		expect(helperRunsOn({ listedModelId: null, reasoning: "high" })).toBe(
			undefined,
		);
	});
	it("names a raw model id in a call's result and leaves a name as it is", () => {
		expect(namedModel("local/codex/gpt-6-luna")).toBe("GPT-6 Luna");
		expect(namedModel("GPT-6 Luna · low")).toBe("GPT-6 Luna · low");
	});
});
