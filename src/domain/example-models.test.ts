import { expect, it } from "vitest";
import { OFFERED_API_MODELS } from "./api-model-list";
import { currentModels, exampleModel } from "./example-models";
import { isRetiredModel } from "./retired-model";

it("hands tests only models the pickers offer today", () => {
	const offered = new Set(
		OFFERED_API_MODELS.map((model) => model.openRouterId),
	);
	for (const tier of ["frontier", "balanced", "fast"] as const)
		for (const model of currentModels("openai", tier)) {
			expect(offered.has(model.openRouterId)).toBe(true);
			expect(isRetiredModel(model.directId)).toBe(false);
		}
});

it("gives a different model when one is excluded, and says so when none is left", () => {
	const first = exampleModel("openai", "frontier");
	const second = exampleModel("openai", "frontier", [first.directId]);
	expect(second.directId).not.toBe(first.directId);
	expect(() =>
		exampleModel(
			"openai",
			"frontier",
			currentModels("openai", "frontier").map((model) => model.directId),
		),
	).toThrow(/No current frontier model of openai/);
	expect(() => exampleModel("nobody", "fast")).toThrow();
});
