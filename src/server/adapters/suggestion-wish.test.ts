import { describe, expect, it } from "vitest";
import { turnSettingsWithSuggestionWish } from "./api-turns";
import { withSuggestionWish } from "./suggestion-wish";

describe("turnSettingsWithSuggestionWish cloud switch", () => {
	const wish = (executor: string, env: Record<string, string>) =>
		withSuggestionWish(true, () =>
			turnSettingsWithSuggestionWish({}, executor, env),
		);
	it("asks nothing of a cloud chat unless the server setting is on", () => {
		expect(wish("durable-object", {})).toEqual({});
		expect(wish("node", { YTIMESY_SUGGESTIONS_CLOUD: "0" })).toEqual({});
		expect(wish("durable-object", { YTIMESY_SUGGESTIONS_CLOUD: "1" })).toEqual({
			suggest: true,
		});
	});
	it("leaves a chat on a computer to the person's own switch", () => {
		expect(wish("device", {})).toEqual({ suggest: true });
	});
});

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
