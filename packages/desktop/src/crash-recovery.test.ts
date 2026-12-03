import { expect, it } from "vitest";
import { crashPlan } from "./crash-recovery.ts";

it("reloads a first crash, and asks after a repeat", () => {
	expect(crashPlan([{ at: 1000, reason: "crashed" }], 1000).action).toBe(
		"reload",
	);
	const repeat = crashPlan(
		[
			{ at: 1000, reason: "crashed" },
			{ at: 20_000, reason: "crashed" },
		],
		20_000,
	);
	expect(repeat).toMatchObject({ action: "ask", memory: false });
});

it("offers the home page when memory ran out, not a reload of the same chat", () => {
	const plan = crashPlan(
		[
			{ at: 1000, reason: "oom" },
			{ at: 9000, reason: "oom" },
		],
		9000,
	);
	expect(plan).toMatchObject({ action: "ask", memory: true });
	expect(plan.action === "ask" && plan.message).toBe(
		"This page ran out of memory",
	);
});

it("forgets crashes that are old", () => {
	expect(
		crashPlan(
			[
				{ at: 0, reason: "oom" },
				{ at: 200_000, reason: "oom" },
			],
			200_000,
		).action,
	).toBe("reload");
});
