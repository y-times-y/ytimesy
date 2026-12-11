import { describe, expect, it } from "vitest";
import { errorClassOf } from "#/domain/diagnostics-event";
import { localRevision } from "#/domain/local-route";
import { subscriptionTurnSettings } from "#/domain/subscription-turn";
import { localTurn, loginMissingFailure } from "./device-runner";
import { LocalLoginMissing } from "./device-turn-ports";

const session = (provider: "codex" | "anthropic") =>
	({
		turn: { connection_revision: localRevision(provider) },
	}) as never;
const turn = (settings: Record<string, unknown>) =>
	({
		id: "t1",
		connection_id: "local-x",
		connection_revision: "ignored",
		settings,
	}) as never;

describe("a local Codex turn becomes a plan turn with the composer's speed", () => {
	it("carries Fast from the turn's settings into the plan revision (it was always false)", () => {
		const run = localTurn(
			session("codex"),
			turn({ reasoning: "high", speed: "fast" }),
		);
		expect(run.connection_id).toBeNull();
		expect(subscriptionTurnSettings(run.connection_revision)).toEqual({
			reasoning: "high",
			fast: true,
		});
	});
	it("stays standard without a speed, and ignores any other value", () => {
		for (const settings of [{ reasoning: "low" }, { speed: "ultrafast" }]) {
			const run = localTurn(session("codex"), turn(settings));
			expect(subscriptionTurnSettings(run.connection_revision)?.fast).toBe(
				false,
			);
		}
	});
	it("leaves a model of another provider on its own connection", () => {
		const run = localTurn(session("anthropic"), turn({ speed: "fast" }));
		expect(run.connection_id).not.toBeNull();
		expect(run.connection_revision).toBe("ignored");
	});
});

describe("a turn that finds no login is reported by provider and by what the app believed, never by text", () => {
	it("says the app listed the login as connected but the runner held none", () => {
		const failure = loginMissingFailure(new LocalLoginMissing("codex"), [
			"codex",
			"anthropic",
		]);
		expect(errorClassOf(failure)).toBe("CodexLoginLostError");
	});
	it("says the app did not list it", () => {
		const failure = loginMissingFailure(new LocalLoginMissing("codex"), []);
		expect(errorClassOf(failure)).toBe("CodexLoginMissingError");
		expect(
			errorClassOf(loginMissingFailure(new LocalLoginMissing("xai"), [])),
		).toBe("XaiLoginMissingError");
	});
});
