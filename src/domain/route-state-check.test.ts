import { describe, expect, it } from "vitest";
import { appEventQuietFailure } from "#/features/app/quiet-failure-page";
import { staleRouteClaims } from "./route-state-check";
import { computerThreadChoices } from "./y-squared-local";

const NOW = Date.parse("2026-12-14T20:00:00Z");
const SONNET = "local/claude-code/claude-sonnet-5-5";

// A turn ran on route R on this computer a few minutes ago, but the list the
// Super agent's tools or the composer read says R (or every model) cannot run:
// the two answers disagree (the owner's bug of 2026-12-14). Reported as a
// state-mismatch quiet failure, and checked after every journey.
describe("a route that just ran but is said to be unavailable", () => {
	const claude = computerThreadChoices(
		{ providers: ["claude-code"], folders: [] },
		true,
		{ claudeCode: "signed-in" },
		NOW,
	);
	const none = computerThreadChoices(
		{ providers: [], folders: [] },
		true,
		{},
		NOW,
	);
	const ran = new Map([[SONNET, NOW - 5 * 60_000]]);

	it("is no mismatch while the list offers it", () => {
		expect(staleRouteClaims({ ran, choices: claude, now: NOW })).toEqual([]);
	});
	it("is a mismatch when the list offers nothing", () => {
		expect(staleRouteClaims({ ran, choices: none, now: NOW })).toEqual([
			SONNET,
		]);
	});
	it("is no mismatch when the plan hit its usage limit since (that is the reason)", () => {
		const limited = computerThreadChoices(
			{ providers: ["claude-code"], folders: [] },
			true,
			{ limits: { "claude-code": NOW + 60_000 } },
			NOW,
		);
		expect(staleRouteClaims({ ran, choices: limited, now: NOW })).toEqual([]);
	});
	it("is no mismatch when the login signed out since (the list says so)", () => {
		const signedOut = computerThreadChoices(
			{ providers: [], folders: [] },
			true,
			{ claudeCode: "signed-out" },
			NOW,
		);
		expect(staleRouteClaims({ ran, choices: signedOut, now: NOW })).toEqual(
			[],
		);
	});
	it("forgets a route that ran long ago", () => {
		expect(
			staleRouteClaims({
				ran: new Map([[SONNET, NOW - 2 * 3_600_000]]),
				choices: none,
				now: NOW,
			}),
		).toEqual([]);
	});
});

describe("the page reports the app's mismatch as a quiet failure", () => {
	it("a model mismatch from the app is a state-mismatch of the model", () => {
		expect(appEventQuietFailure("state_mismatch_model")).toEqual({
			kind: "state-mismatch",
			field: "model",
		});
		expect(appEventQuietFailure("update_ready")).toBeNull();
	});
});
