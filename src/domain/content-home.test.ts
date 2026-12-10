import { describe, expect, it } from "vitest";
import { savesPastedSecretsFor } from "./content-home";

describe("savesPastedSecretsFor", () => {
	it("saves secrets pasted into a chat the server stores", () => {
		expect(savesPastedSecretsFor("account")).toBe(true);
		expect(savesPastedSecretsFor(null)).toBe(true);
		expect(savesPastedSecretsFor(undefined)).toBe(true);
	});

	it("saves nothing for a chat whose content stays on its computer: the send is refused, so a key in it must not be stored on the server", () => {
		expect(savesPastedSecretsFor("device")).toBe(false);
	});
});
