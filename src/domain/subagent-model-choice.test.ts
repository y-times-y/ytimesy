import { describe, expect, it } from "vitest";
import {
	pickSubagentModel,
	subagentModelListText,
	subagentModelPool,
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
	it("gives a cloud lead no local and no Claude-plan model", () => {
		expect(
			subagentModelPool(all, "gpt-6-luna").map((entry) => entry.id),
		).toEqual([luna.id, sol.id, used.id]);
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
	it("falls back to the model's default with a notice for an unsupported level", () => {
		const picked = pickSubagentModel({
			request: "gpt-6-luna",
			reasoning: "max",
			pool,
		});
		expect(picked).toMatchObject({
			ok: true,
			model: { reasoning: "medium" },
			notice: expect.stringContaining('"max" is not offered by GPT-6 Luna'),
		});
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
