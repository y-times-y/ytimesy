import { describe, expect, it } from "vitest";
import { modelLogoProvider, triggerLogoProvider } from "./model-provider-logo";

describe("the trigger's mark for a model on the user's computer", () => {
	it("shows the login's vendor, not an empty placeholder", () => {
		expect(
			triggerLogoProvider("local/claude-code/claude-opus-5-5", null, false),
		).toBe("claude-code");
		expect(triggerLogoProvider("local/codex/gpt-6", null, false)).toBe("codex");
	});

	it("still shows nothing for an unknown id", () => {
		expect(triggerLogoProvider("mystery", null, false)).toBeNull();
	});
});

describe("the hover card's mark for a model on the user's computer", () => {
	it("is the login's vendor, not OpenRouter's", () => {
		expect(modelLogoProvider("local/claude-code/claude-opus-5-5")).toBe(
			"claude-code",
		);
		expect(modelLogoProvider("local/codex/gpt-6")).toBe("codex");
		expect(modelLogoProvider("local/xai/grok-4")).not.toBe("openrouter");
	});
});
