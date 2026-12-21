import { expect, it } from "vitest";
import { kindWord } from "./customization-kind";

it("names a customization in plain words", () => {
	expect(kindWord(["theme"])).toBe("Theme");
	expect(kindWord(["panel.tab", "background"])).toBe("Background");
	expect(kindWord(["panel.tab"])).toBe("Mod");
	expect(kindWord([])).toBe("Mod");
});
