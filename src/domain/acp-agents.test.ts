import { expect, it } from "vitest";
import { capabilitiesFromState, capabilityModels } from "./local-capabilities";
import { localModelOptions } from "./local-route";
import { localSections } from "./local-sections";
import { groupLocalModels } from "./local-sources";

it("an agent's own models are offered as it listed them, not filtered by the curated catalog", () => {
	expect(
		localModelOptions(["acp-antigravity"], {
			"acp-antigravity": [{ id: "weird-model-7", label: "Weird 7" }],
		}),
	).toEqual([
		{
			id: "local/acp-antigravity/weird-model-7",
			label: "Weird 7",
			provider: "acp-antigravity",
		},
	]);
});

it("before the agent has listed models, its default is the one choice", () => {
	expect(localModelOptions(["acp-grok"]).map((m) => m.id)).toEqual([
		"local/acp-grok/default",
	]);
});

it("a computer that has the agent reports its models and the picker gets a section for it", () => {
	const caps = capabilitiesFromState({
		providers: ["acp-antigravity"],
		folders: ["/p"],
		planModels: { "acp-antigravity": [{ id: "m1", label: "M1" }] },
	});
	const models = capabilityModels(caps);
	expect(models.map((m) => m.id)).toEqual(["local/acp-antigravity/m1"]);
	expect(localSections(models)[0]).toMatchObject({
		id: "acp-antigravity",
		kind: "plan",
		name: "Antigravity",
		line: "Antigravity on this computer",
	});
	expect(groupLocalModels(models)[0]).toMatchObject({ plan: true });
});
