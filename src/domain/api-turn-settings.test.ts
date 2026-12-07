import { expect, it } from "vitest";
import { apiTurnSettings, localTurnUsesFast } from "./api-turn-settings";
import { localRevision } from "./local-route";

it("keeps only settings a turn can use", () => {
	expect(apiTurnSettings({ reasoning: "high", speed: "fast" })).toEqual({
		reasoning: "high",
		speed: "fast",
	});
	expect(apiTurnSettings({ reasoning: "", speed: "turbo" })).toEqual({});
	expect(apiTurnSettings(null)).toEqual({});
});

it("keeps the larger context window only when it was chosen", () => {
	expect(apiTurnSettings({ alternateContext: true })).toEqual({
		alternateContext: true,
	});
	expect(apiTurnSettings({ alternateContext: "yes" })).toEqual({});
	expect(apiTurnSettings({ alternateContext: false })).toEqual({});
});

it("runs a local Codex turn fast only when the turn asks for it", () => {
	const codex = localRevision("codex");
	expect(localTurnUsesFast(codex, { speed: "fast" })).toBe(true);
	expect(localTurnUsesFast(codex, {})).toBe(false);
	expect(localTurnUsesFast(codex, { speed: "ultrafast" })).toBe(false);
	// Another provider, or a route that is not a computer's, never does.
	expect(localTurnUsesFast(localRevision("anthropic"), { speed: "fast" })).toBe(
		false,
	);
	expect(localTurnUsesFast("codex-subscription:v1:{}", { speed: "fast" })).toBe(
		false,
	);
	expect(localTurnUsesFast(null, { speed: "fast" })).toBe(false);
});
