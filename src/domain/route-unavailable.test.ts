import { describe, expect, it } from "vitest";
import {
	ClaudeSubscriptionLimitReached,
	SubscriptionUsageLimitReached,
} from "./api-turn-failure";
import { planLimitOf, routeUnavailableText } from "./route-unavailable";
import { computerThreadChoices } from "./y-squared-local";
import { modelListText } from "./y-squared-models";

const NOW = Date.parse("2026-12-14T20:00:00Z");

describe("why a route cannot run, in words the person can act on", () => {
	it("a plan at its usage limit says which plan and when it resets", () => {
		const text = routeUnavailableText(
			{
				kind: "usage-limit",
				plan: "Claude",
				resetsAt: NOW + 130 * 60_000,
			},
			NOW,
		);
		expect(text).toMatch(/Claude plan hit its usage limit/);
		expect(text).toMatch(/resets in 2 h 10 min/);
		expect(text).toContain("2026-12-14T22:10Z");
	});
	it("a plan at its usage limit with no known reset says when it renews", () => {
		expect(
			routeUnavailableText(
				{ kind: "usage-limit", plan: "ChatGPT", resetsAt: null },
				NOW,
			),
		).toMatch(
			/ChatGPT plan hit its usage limit; it resets when its usage window renews/,
		);
	});
	it("an expired login says which and how to reconnect", () => {
		const text = routeUnavailableText(
			{ kind: "login-expired", login: "codex-cli" },
			NOW,
		);
		expect(text).toMatch(/ChatGPT login .*expired/i);
		expect(text).toMatch(/codex login/);
	});
	it("a signed-out Claude Code says how to sign in", () => {
		expect(
			routeUnavailableText({ kind: "signed-out", login: "claude-code" }, NOW),
		).toMatch(/Claude Code on this computer is signed out.*`claude`/);
	});
	it("no login says where", () => {
		expect(
			routeUnavailableText({ kind: "no-login", where: "computer" }, NOW),
		).toMatch(/no model login on this computer/i);
		expect(
			routeUnavailableText({ kind: "no-login", where: "account" }, NOW),
		).toMatch(/no model sign-in or key/i);
	});
});

describe("a plan's usage limit read from a failed turn", () => {
	it("knows the Claude plan and the ChatGPT plan, with their reset", () => {
		const at = new Date(NOW + 3_600_000);
		expect(planLimitOf(new ClaudeSubscriptionLimitReached(at))).toEqual({
			provider: "claude-code",
			resetsAt: at.getTime(),
		});
		expect(planLimitOf(new SubscriptionUsageLimitReached(null))).toEqual({
			provider: "codex",
			resetsAt: null,
		});
		expect(planLimitOf(new Error("boom"))).toBeNull();
	});
});

describe("the computer's models when a plan is at its limit", () => {
	it("are listed but not usable, with the reset time", () => {
		const choices = computerThreadChoices(
			{ providers: ["claude-code"], folders: [] },
			true,
			{
				claudeCode: "signed-in",
				limits: { "claude-code": NOW + 30 * 60_000 },
			},
			NOW,
		);
		expect(choices.models.length).toBeGreaterThan(0);
		expect(choices.models.every((model) => !model.usable)).toBe(true);
		const text = modelListText(choices);
		expect(text).toMatch(
			/Claude plan hit its usage limit; it resets in 30 min/,
		);
	});
	it("are usable again once the reset time passed", () => {
		const choices = computerThreadChoices(
			{ providers: ["claude-code"], folders: [] },
			true,
			{ limits: { "claude-code": NOW - 1 } },
			NOW,
		);
		expect(choices.models.every((model) => model.usable)).toBe(true);
	});
});
