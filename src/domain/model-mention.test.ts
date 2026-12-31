import { expect, it } from "vitest";
import { modelNameSegments } from "./model-mention";
import { MODEL_REGISTRY } from "./model-registry";

const models = (text: string) =>
	modelNameSegments(text).flatMap((segment) =>
		segment.kind === "model" ? [[segment.name, segment.maker]] : [],
	);

it("finds the models a sentence names, with their makers", () => {
	expect(
		models(
			"Refunds on GPT-6.3 Astra, Pay on Claude Opus 5.6 and tests on Grok 4.7.",
		),
	).toEqual([
		["GPT-6.3 Astra", "openai"],
		["Claude Opus 5.6", "anthropic"],
		["Grok 4.7", "grok"],
	]);
	expect(models("Opus 5.6 and GPT\u20116.1 Sol (Gemini 4 Neon)")).toEqual([
		["Opus 5.6", "anthropic"],
		["GPT\u20116.1 Sol", "openai"],
		["Gemini 4 Neon", "google"],
	]);
});

it("knows every model the app lists by its name", () => {
	for (const { label } of MODEL_REGISTRY) {
		const name = label.replace(/ \(.*\)$/, "");
		expect(models(`on ${name}, then`).map(([found]) => found)).toEqual([name]);
	}
});

it("leaves words, ids and paths alone", () => {
	for (const text of [
		"Claude wrote it with Gemini",
		"Opus is a music format",
		"magnum Opus5",
		"gpt-6.3-astra",
		"docs/GPT-6 notes".replace(" notes", "/notes"),
		"GPT-6.3-astra-high",
		"Grok 2026",
	])
		expect(models(text), text).toEqual([]);
});

it("keeps every character of the text", () => {
	const text = "a GPT-6 Luna b\n Kimi K3";
	expect(
		modelNameSegments(text)
			.map((s) => (s.kind === "text" ? s.text : s.name))
			.join(""),
	).toBe(text);
	expect(modelNameSegments("")).toEqual([{ kind: "text", text: "" }]);
});
