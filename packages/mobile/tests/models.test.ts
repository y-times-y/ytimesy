import { describe, expect, it } from "vitest";
import type { ListedModel } from "#/domain/listed-model";
import { modelSections, searchModels, tidied } from "@/lib/models";

const KEY = "33333333-3333-4333-8333-333333333333";
const PLAN = "44444444-4444-4444-8444-444444444444";
const route = (connection: string, id: string) => `api/${connection}/${encodeURIComponent(id)}`;
/** The models as the server really names them. */
const chatgpt: ListedModel[] = [
	{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", reasoning: { levels: [{ id: "low", label: "low" }, { id: "xhigh", label: "xhigh" }], defaultLevelId: "low" } },
];
const api: ListedModel[] = [
	{ id: "claude-code/claude-opus-5-5", label: "Claude Opus 5.5" },
	{ id: route(KEY, "x-ai/grok-4.7"), label: "Grok 4.7 · OpenRouter" },
	{ id: route(KEY, "anthropic/claude-haiku-5.5"), label: "Claude Haiku 5.5 · OpenRouter" },
	{ id: route(PLAN, "grok-4.7"), label: "Grok 4.7 · Grok plan" },
	{ id: route(PLAN.replace("4444", "5555"), "my-model"), label: "my-model · Office" },
];

describe("the model picker's sources", () => {
	const sections = modelSections(chatgpt, api);
	it("puts the plans first, each with its own mark", () => {
		expect(sections.map(({ title, caption, mark }) => [title, caption, mark])).toEqual([
			["ChatGPT", "Your plan", "openai"],
			["Claude", "Your plan", "anthropic"],
			["Grok", "Your plan", "grok"],
			["xAI", "OpenRouter", "x-ai"],
			["Anthropic", "OpenRouter", "anthropic"],
			["Office", "Your endpoint", "custom"],
		]);
	});
	it("names a model without its connection, and a level in words", () => {
		expect(sections.flatMap(({ models }) => models.map(({ label }) => label))).toEqual([
			"GPT-6.1 Sol", "Claude Opus 5.5", "Grok 4.7", "Grok 4.7", "Claude Haiku 5.5", "my-model",
		]);
		expect(sections[0]?.models[0]?.reasoning?.levels.map(({ label }) => label)).toEqual(["Low", "Extra high"]);
	});
	it("keeps a dot that belongs to a plan model's own name", () => {
		expect(tidied({ id: "gpt-7", label: "GPT-7 · Preview" }).label).toBe("GPT-7 · Preview");
	});
	it("finds a model by its name or where it comes from", () => {
		const ids = (query: string) => searchModels(sections, query).map(({ model }) => model.label);
		expect(ids("opus")).toEqual(["Claude Opus 5.5"]);
		expect(ids("grok")).toEqual(["Grok 4.7", "Grok 4.7"]);
		expect(ids("openrouter haiku")).toEqual(["Claude Haiku 5.5"]);
	});
});
