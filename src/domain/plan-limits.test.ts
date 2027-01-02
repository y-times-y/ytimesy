import { describe, expect, it } from "vitest";
import { claudePlanUsageBars } from "./claude-plan-usage";
import { grokPlanUsageBars } from "./grok-plan-usage";
import {
	PLAN_READING_STALE_MS,
	planLimits,
	planLimitsText,
	planNearlySpent,
	routeLimitLines,
} from "./plan-limits";

const NOW = Date.UTC(2026, 11, 31, 20, 0);
const HOUR = 3_600_000;
const claude = (usedPercent: number, readAt: number, resetsAt = NOW + HOUR) =>
	planLimits(
		claudePlanUsageBars(
			{
				status: "allowed",
				resetsAt: null,
				windows: [
					{ id: "5h", usedPercent, resetsAt },
					{ id: "7d", usedPercent: 40, resetsAt: NOW + 48 * HOUR },
				],
				readAt,
			},
			NOW,
		),
		readAt,
	);

describe("what is left of a plan, as an agent reads it", () => {
	it("a fresh reading: percent left and reset per window, and its age", () => {
		expect(planLimitsText(claude(38, NOW - 2 * 60_000) as never, NOW)).toBe(
			"5h 62% left, resets 2026-12-31 21:00 UTC; Week 60% left, resets 2027-01-02 20:00 UTC; read 2 min ago",
		);
	});

	it("marks a reading stale only once it is older than the limit", () => {
		const text = (age: number) =>
			planLimitsText(claude(38, NOW - age) as never, NOW);
		expect(text(PLAN_READING_STALE_MS)).not.toContain("STALE");
		expect(text(PLAN_READING_STALE_MS + 60_000)).toContain(
			"read 16 min ago (STALE",
		);
		expect(text(3 * HOUR)).toContain("read 3 h ago (STALE");
		expect(text(72 * HOUR)).toContain("read 3 days ago (STALE");
	});

	it("a clock slightly behind the reading reads as just now", () => {
		expect(planLimitsText(claude(38, NOW + 5_000) as never, NOW)).toContain(
			"read just now",
		);
	});

	it("no reading is no limits, never an invented number", () => {
		expect(planLimits([], NOW)).toBeUndefined();
		expect(
			routeLimitLines(
				[
					{ route: "Codex (ChatGPT plan)", billing: "plan" },
					{ route: "Work (API key)", billing: "key" },
					{ route: "xAI on this computer" },
				],
				NOW,
			),
		).toEqual([
			"Left on each route (it is 2026-12-31 20:00 UTC):",
			"- Codex (ChatGPT plan): plan limits not known",
			"- Work (API key): no balance known",
			"- xAI on this computer: limits not known",
		]);
	});

	it("says a plan's limits once, however many models run on it", () => {
		const limits = claude(38, NOW);
		const on = { route: "Claude plan", billing: "plan", limits } as const;
		expect(routeLimitLines([on, on, on], NOW)).toHaveLength(2);
	});
});

describe("a plan at 90% or more is nearly used up", () => {
	it("Claude: from 90%, and not once that window reset", () => {
		expect(planNearlySpent(claude(89, NOW))).toBe(false);
		expect(planNearlySpent(claude(90, NOW))).toBe(true);
		expect(planNearlySpent(claude(95, NOW - HOUR, NOW - 1))).toBe(false);
	});
	it("Grok: from 90%", () => {
		const grok = (usedPercent: number) =>
			planLimits(
				grokPlanUsageBars(
					{
						windows: [{ id: "weekly", usedPercent, resetsAt: NOW + HOUR }],
						readAt: NOW,
					},
					NOW,
				),
				NOW,
			);
		expect(planNearlySpent(grok(89))).toBe(false);
		expect(planNearlySpent(grok(90))).toBe(true);
	});
	it("an unknown plan is not called nearly used up", () => {
		expect(planNearlySpent(undefined)).toBe(false);
	});
});
