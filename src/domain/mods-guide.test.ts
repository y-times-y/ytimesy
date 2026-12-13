import { describe, expect, it } from "vitest";
import { MOD_CAPABILITIES, MOD_EVENTS, MOD_SLOT_TYPES } from "./mod-manifest";
import { MOD_API_SECTIONS, modsGuideFiles } from "./mods-guide";
import { UI_REGIONS, UI_TOKENS } from "./ui-regions";

describe("the Customize guide", () => {
	const [agents, skill] = modsGuideFiles(MOD_API_SECTIONS);

	it("is AGENTS.md plus a built-in skill the agent finds like any repository skill", () => {
		expect(agents?.path).toBe("AGENTS.md");
		expect(skill?.path).toBe(".agents/skills/customize-ytimesy/SKILL.md");
		expect(skill?.text).toMatch(/^---\nname: customize-ytimesy\ndescription: /);
		expect(agents?.text).toContain(skill?.path);
	});

	it("names every region, token, slot, capability and event the app has", () => {
		for (const name of [
			...Object.keys(UI_REGIONS).map((region) => `[data-slot="${region}"]`),
			...Object.keys(UI_TOKENS),
			...MOD_SLOT_TYPES,
			...MOD_CAPABILITIES,
			...MOD_EVENTS,
		])
			expect(skill?.text, name).toContain(name);
	});
});
