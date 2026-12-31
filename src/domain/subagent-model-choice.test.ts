import { describe, expect, it } from "vitest";
import {
	helperReasoning,
	localSubagentModels,
	pickSubagentModel,
	pickSubagentReasoning,
	subagentModelListText,
	subagentModelPool,
	withheldPaidModels,
} from "./subagent-model-choice";
import type { ThreadModel } from "./y-squared-models";

const model = (fields: Partial<ThreadModel> & { id: string }): ThreadModel => ({
	label: fields.id,
	harness: "api",
	route: "route",
	tier: "balanced",
	reasoning: [],
	speeds: [],
	usable: true,
	...fields,
});

const luna = model({
	id: "gpt-6-luna",
	label: "GPT-6 Luna",
	harness: "codex",
	tier: "fast",
	reasoning: ["low", "medium", "high"],
	defaultReasoning: "medium",
});
const sol = model({
	id: "api/c1/anthropic%2Fclaude-opus-5.5",
	label: "Claude Opus 5.5",
	tier: "frontier",
	reasoning: ["low", "high"],
	defaultReasoning: "high",
});
const used = model({
	id: "api/c2/x",
	label: "Spent",
	usable: false,
	unavailable: "plan used up until 2026-12-03 10:00 UTC",
});
const claude = model({ id: "claude-code/claude-opus-5-5", label: "Opus" });
const local = model({
	id: "local/openai/gpt-6-luna",
	label: "Luna here",
	reasoning: ["low", "high"],
	defaultReasoning: "low",
});

describe("subagentModelPool", () => {
	const all = [luna, sol, used, claude, local];
	it("gives a cloud lead every cloud model, the Claude plan's too, and no local one", () => {
		expect(
			subagentModelPool(all, "gpt-6-luna").map((entry) => entry.id),
		).toEqual([luna.id, sol.id, used.id, claude.id]);
	});
	it("gives a lead on a computer only that computer's models", () => {
		expect(
			subagentModelPool(all, "local/openai/gpt-6-luna").map(
				(entry) => entry.id,
			),
		).toEqual([local.id]);
	});
});

describe("subagentModelListText", () => {
	it("lists usable models with cost class and reasoning, one line each", () => {
		const text = subagentModelListText([luna, sol, used], false);
		expect(text).toContain(
			"gpt-6-luna | GPT-6 Luna | cheap | reasoning low/medium/high (default medium)",
		);
		expect(text).toContain("| costly |");
		expect(text).not.toContain("Spent");
	});
	it("marks the lead's own model, so it can tell another family apart", () => {
		const lines = subagentModelListText([luna, sol], false, luna.id).split(
			"\n",
		);
		expect(lines.find((line) => line.startsWith(luna.id))).toContain(
			"your own model",
		);
		expect(lines.find((line) => line.startsWith(sol.id))).not.toContain(
			"your own model",
		);
	});
	it("says what is left of each plan, a used-up one too, before the models", () => {
		const now = Date.UTC(2026, 11, 31, 20, 0);
		const limits = {
			windows: [{ label: "Week", leftPercent: 0, resetsAt: now + 3_600_000 }],
			readAt: now - 60_000,
		};
		const lines = subagentModelListText(
			[
				{ ...luna, route: "Work (API key)", billing: "key" },
				{ ...used, route: "Claude plan", billing: "plan", limits },
			],
			false,
			luna.id,
			now,
		).split("\n");
		expect(lines.slice(1, 5)).toEqual([
			"Left on each route (it is 2026-12-31 20:00 UTC):",
			"- Work (API key): no balance known",
			"- Claude plan: Week 0% left, resets 2026-12-31 21:00 UTC; read 1 min ago",
			"Models:",
		]);
		expect(lines[5]).toContain("on Work (API key)");
	});
	it("says when nothing is usable", () => {
		expect(subagentModelListText([used], false)).toBe(
			"No other model is usable right now.",
		);
	});
});

describe("pickSubagentModel", () => {
	const pool = [luna, sol, used];
	it("takes an id and a supported level", () => {
		expect(
			pickSubagentModel({ request: "gpt-6-luna", reasoning: "high", pool }),
		).toEqual({
			ok: true,
			model: {
				harness: "codex",
				listedModelId: "gpt-6-luna",
				reasoning: "high",
				label: "GPT-6 Luna · high",
			},
		});
	});
	it("takes the exact name too", () => {
		const picked = pickSubagentModel({ request: "claude opus 5.5", pool });
		expect(picked.ok && picked.model.listedModelId).toBe(sol.id);
	});
	it("refuses a level the model does not offer, naming the ones it does", () => {
		expect(
			pickSubagentModel({ request: "gpt-6-luna", reasoning: "max", pool }),
		).toEqual({
			ok: false,
			error:
				'GPT-6 Luna has no reasoning level "max" (it has low, medium, high).',
		});
		expect(
			pickSubagentModel({
				request: "Plain",
				reasoning: "high",
				pool: [model({ id: "plain", label: "Plain" })],
			}),
		).toEqual({ ok: false, error: "Plain has no reasoning setting." });
	});
	it("uses the lead's effort when the model offers it and none is asked for", () => {
		const picked = pickSubagentModel({
			request: "gpt-6-luna",
			pool,
			parentEffort: "high",
		});
		expect(picked.ok && picked.model.reasoning).toBe("high");
		const other = pickSubagentModel({
			request: "claude opus 5.5",
			pool,
			parentEffort: "medium",
		});
		expect(other.ok && other.model.reasoning).toBe("high");
	});
	it("refuses an unknown model in one line, never substituting", () => {
		const picked = pickSubagentModel({ request: "gpt-9", pool });
		expect(picked).toEqual({
			ok: false,
			error: 'Unknown model "gpt-9". See agent_models.',
		});
	});
	it("refuses a model that is not usable now, naming why", () => {
		const picked = pickSubagentModel({ request: "Spent", pool });
		expect(picked).toEqual({
			ok: false,
			error:
				"Spent is not usable now: plan used up until 2026-12-03 10:00 UTC. See agent_models.",
		});
	});
	it("refuses a local model from a pool that has none", () => {
		const cloud = subagentModelPool([luna, local], "gpt-6-luna");
		expect(pickSubagentModel({ request: local.id, pool: cloud }).ok).toBe(
			false,
		);
	});
});

describe("pickSubagentReasoning", () => {
	const own = {
		harness: "codex",
		listedModelId: luna.id,
		label: luna.id,
	} as const;
	it("runs the default model at the level asked for, even while the list calls it unusable", () => {
		expect(
			pickSubagentReasoning({
				model: own,
				reasoning: "High",
				pool: [{ ...luna, usable: false }],
			}),
		).toEqual({
			ok: true,
			model: {
				harness: "codex",
				listedModelId: luna.id,
				reasoning: "high",
				label: "GPT-6 Luna · high",
			},
		});
	});
	it("refuses a level the default model lacks", () => {
		expect(
			pickSubagentReasoning({ model: own, reasoning: "max", pool: [luna] }),
		).toEqual({
			ok: false,
			error:
				'GPT-6 Luna has no reasoning level "max" (it has low, medium, high).',
		});
	});
	it("refuses when the default model's levels cannot be read, never guessing", () => {
		const picked = pickSubagentReasoning({
			model: own,
			reasoning: "high",
			pool: [],
		});
		expect(picked).toEqual({
			ok: false,
			error:
				"The default model's reasoning levels cannot be read right now; pass a model from agent_models with it, or omit reasoning.",
		});
	});
});

describe("withheldPaidModels: a paid API key is never spent unasked", () => {
	const key = { ...sol, billing: "key" as const };
	const otherKey = model({ id: "api/c9/x", label: "X", billing: "key" });
	const plan = { ...luna, billing: "plan" as const };
	const grokPlan = model({ id: "api/g1/grok", billing: "plan" });
	const usable = (models: readonly ThreadModel[]) =>
		models.filter((entry) => entry.usable).map((entry) => entry.id);
	const all = [plan, grokPlan, key, otherKey];

	it("keeps every key from a lead on a plan while the person is asked first", () => {
		const held = withheldPaidModels(all, plan.id, true);
		expect(usable(held)).toEqual([plan.id, grokPlan.id]);
		expect(
			pickSubagentModel({ request: key.id, reasoning: "low", pool: held }),
		).toEqual({
			ok: false,
			error:
				"Claude Opus 5.5 is not usable now: it bills an API key, and this person is asked before one is used. See agent_models.",
			// What to ask about, and what a yes lets run.
			asksFirst: {
				model: expect.objectContaining({ id: key.id, usable: false }),
				picked: {
					harness: "api",
					listedModelId: key.id,
					reasoning: "low",
					label: "Claude Opus 5.5 · low",
				},
			},
		});
	});
	it("lets them through when the person turned that off", () => {
		expect(usable(withheldPaidModels(all, plan.id, false))).toHaveLength(4);
	});
	it("a chat already on one paid model may use that one, not the rest of the key", () => {
		expect(usable(withheldPaidModels(all, key.id, true))).toEqual([
			plan.id,
			grokPlan.id,
			key.id,
		]);
	});
	it("lists a held model with what it takes, and never one that is down", () => {
		const text = subagentModelListText(
			withheldPaidModels([...all, used], plan.id, true),
			false,
			plan.id,
		);
		expect(text).toContain("the person is asked first");
		expect(text).not.toContain("Spent");
	});
	it("prefers a plan's route to the same model on a key", () => {
		const onPlan = model({ id: "p", label: "Twin", billing: "plan" });
		const onKey = model({ id: "k", label: "Twin", billing: "key" });
		const picked = pickSubagentModel({
			request: "Twin",
			pool: withheldPaidModels([onKey, onPlan], plan.id, true),
		});
		expect(picked).toMatchObject({ ok: true, model: { listedModelId: "p" } });
	});
	it("treats a lead it does not know as one on a plan", () => {
		expect(usable(withheldPaidModels(all, "gone", true))).toEqual([
			plan.id,
			grokPlan.id,
		]);
	});
	it("holds back a login that may be a key, except the model the lead runs on", () => {
		const grok = model({ id: "local/xai/grok-5" });
		const grokMini = model({ id: "local/xai/grok-5-mini" });
		const paid = model({ id: "local/openai/gpt-6-luna", billing: "key" });
		const codex = model({ id: "local/codex/gpt-6-luna", billing: "plan" });
		const here = [grok, grokMini, paid, codex];
		expect(usable(withheldPaidModels(here, codex.id, true))).toEqual([
			codex.id,
		]);
		expect(usable(withheldPaidModels(here, grok.id, true))).toEqual([
			grok.id,
			codex.id,
		]);
	});
	it("keeps the reason a model was already down for", () => {
		const [down] = withheldPaidModels(
			[{ ...key, usable: false, unavailable: "sign-in expired" }],
			plan.id,
			true,
		);
		expect(down?.unavailable).toBe("sign-in expired");
	});
});

describe("helperReasoning", () => {
	const helper = {
		listedModelId: "local/codex/gpt-6-luna",
		agentBudget: { steps: 1, minutes: 1, tokens: 1, reasoning: "high" },
	};
	it("is the level a helper was started at, on the model it was started on", () => {
		expect(helperReasoning(helper, helper.listedModelId)).toBe("high");
		expect(helperReasoning(helper, "local/codex/other")).toBeUndefined();
		expect(
			helperReasoning(
				{ listedModelId: helper.listedModelId },
				helper.listedModelId,
			),
		).toBeUndefined();
	});
});

describe("localSubagentModels", () => {
	it("says which of a computer's logins are plans and which are keys", () => {
		const billing = new Map(
			localSubagentModels({
				providers: ["codex", "claude-code", "openai", "xai"],
				folders: [],
				planModels: { codex: [{ id: "gpt-6-luna", label: "GPT-6 Luna" }] },
			}).map((entry) => [entry.id.split("/")[1], entry.billing]),
		);
		expect(Object.fromEntries(billing)).toEqual({
			codex: "plan",
			"claude-code": "plan",
			openai: "key",
			xai: undefined,
		});
	});
});
