import { describe, expect, it } from "vitest";
import { triggerLogoProvider } from "./model-provider-logo";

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
