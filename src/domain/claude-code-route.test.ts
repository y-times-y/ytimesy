import { expect, it } from "vitest";
import { API_MODEL_LIST } from "./api-model-list";
import { matchesModelSearch } from "./browse-models";
import {
	claudeCodeCoveredOpenRouterIds,
	claudeCodeListedModels,
	claudeCodeSearchMatches,
	runsClaudeCode,
} from "./claude-code-route";
import { localRouteId } from "./local-route";

it("finds the connected Claude subscription's models in a picker search", () => {
	const models = claudeCodeListedModels();
	expect(
		claudeCodeSearchMatches(models, "Opus 5.5").map(({ id, label }) => ({
			id,
			label,
		})),
	).toEqual([{ id: "claude-code/claude-opus-5-5", label: "Claude Opus 5.5" }]);
	expect(claudeCodeSearchMatches(models, "claude")).toHaveLength(6);
	expect(claudeCodeSearchMatches(models, "anthropic")).toHaveLength(6);
	expect(
		claudeCodeSearchMatches(models, "Opus 5.6").map(({ id }) => id),
	).toEqual(["claude-code/claude-opus-5-6"]);
	expect(
		claudeCodeSearchMatches(models, "Sonnet 5.6").map(({ id }) => id),
	).toEqual(["claude-code/claude-sonnet-5-6"]);
	expect(claudeCodeSearchMatches(models, "Fable 5.1")).toEqual([]);
	expect(
		claudeCodeSearchMatches(models, "Fable 5.2").map(({ id, label }) => ({
			id,
			label,
		})),
	).toEqual([
		{ id: "claude-code/claude-fable-5-2", label: "Claude Fable 5.2" },
	]);
	expect(claudeCodeSearchMatches(models, "Mythos")).toEqual([]);
	expect(claudeCodeSearchMatches(models, "gpt")).toEqual([]);
	expect(claudeCodeSearchMatches(models, "  ")).toEqual([]);
	// A refused or disconnected subscription lists no models, so search finds none.
	expect(claudeCodeSearchMatches([], "Opus 5.5")).toEqual([]);
});

it("hides the locked API-key copy of a model the subscription covers", () => {
	const covered = claudeCodeCoveredOpenRouterIds(
		claudeCodeSearchMatches(claudeCodeListedModels(), "Opus 5.5"),
	);
	const locked = API_MODEL_LIST.filter(
		(model) =>
			matchesModelSearch(model, "Opus 5.5") &&
			!covered.includes(model.openRouterId),
	);
	expect(covered).toEqual(["anthropic/claude-opus-5.5"]);
	expect(locked.map((model) => model.label)).not.toContain("Claude Opus 5.5");
	expect(
		claudeCodeCoveredOpenRouterIds(
			claudeCodeSearchMatches(claudeCodeListedModels(), "5.6"),
		).sort(),
	).toEqual(["anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6"]);
	expect(claudeCodeCoveredOpenRouterIds([])).toEqual([]);
});

it("offers no context window option: the subscription's models already run 1M", () => {
	// code.claude.com/docs/en/model-config: Opus, Sonnet and Haiku 5.5 run the
	// 1M window by default, and a [1m] suffix has no effect on them.
	expect(
		claudeCodeListedModels().filter((model) => model.contextWindow),
	).toEqual([]);
});

it("lists Claude's effort levels on every subscription model so the picker can show them", () => {
	for (const model of claudeCodeListedModels()) {
		expect(model.reasoning?.levels.map((level) => level.id)).toEqual([
			"low",
			"medium",
			"high",
			"xhigh",
			"max",
		]);
		expect(model.reasoning?.defaultLevelId).toBe("medium");
	}
});

it("lists the newest models first, so Opus 5.6 is at the top of the picker", () => {
	expect(claudeCodeListedModels().map(({ label }) => label)).toEqual([
		"Claude Opus 5.6",
		"Claude Sonnet 5.6",
		"Claude Opus 5.5",
		"Claude Sonnet 5.5",
		"Claude Haiku 5.5",
		"Claude Fable 5.2",
	]);
});

it("knows Claude Code in the cloud and on a computer, and no other model", () => {
	expect(runsClaudeCode("claude-code/claude-opus-5-6")).toBe(true);
	expect(runsClaudeCode(localRouteId("claude-code", "claude-opus-5-6"))).toBe(
		true,
	);
	expect(runsClaudeCode(localRouteId("anthropic", "claude-opus-5-6"))).toBe(
		false,
	);
	expect(runsClaudeCode("")).toBe(false);
});
