import { describe, expect, it } from "vitest";
import { turnSettingsWithSuggestionWish } from "./api-turns";
import { withSuggestionWish } from "./suggestion-wish";

describe("turnSettingsWithSuggestionWish", () => {
	it("asks only for a send whose page wants it, never by inheritance", () => {
		expect(
			turnSettingsWithSuggestionWish({ reasoning: "low", suggest: true }),
		).toEqual({ reasoning: "low" });
		expect(
			withSuggestionWish(true, () => turnSettingsWithSuggestionWish({})),
		).toEqual({ suggest: true });
		expect(
			withSuggestionWish(false, () =>
				turnSettingsWithSuggestionWish(undefined),
			),
		).toEqual({});
	});
});
