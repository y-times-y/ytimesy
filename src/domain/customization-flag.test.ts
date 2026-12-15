import { describe, expect, it } from "vitest";
import {
	customizationEnabledFor,
	customizationMayBeOn,
} from "./customization-flag";

const owner = { id: "owner-id", email: "Owner@Example.test" };
const someone = { id: "someone-id", email: "someone@example.test" };

describe("customization flag (YTIMESY_CUSTOMIZATION_USERS)", () => {
	it("is off for everyone when the setting is unset or empty (production's default)", () => {
		for (const setting of [undefined, "", "  ", " , ,"]) {
			expect(customizationMayBeOn(setting)).toBe(false);
			expect(customizationEnabledFor(setting, owner)).toBe(false);
			expect(customizationEnabledFor(setting, null)).toBe(false);
		}
	});

	it("is on for everyone, signed in or not, with *", () => {
		expect(customizationMayBeOn("*")).toBe(true);
		expect(customizationEnabledFor("*", owner)).toBe(true);
		expect(customizationEnabledFor("*", null)).toBe(true);
		expect(customizationEnabledFor("other-id, *", someone)).toBe(true);
	});

	it("is on only for the listed user ids", () => {
		const setting = "owner-id, another-id";
		expect(customizationMayBeOn(setting)).toBe(true);
		expect(customizationEnabledFor(setting, owner)).toBe(true);
		expect(customizationEnabledFor(setting, someone)).toBe(false);
		expect(customizationEnabledFor(setting, null)).toBe(false);
	});

	it("matches listed emails without regard to case", () => {
		expect(customizationEnabledFor("owner@example.test", owner)).toBe(true);
		expect(customizationEnabledFor(" OWNER@EXAMPLE.TEST ", owner)).toBe(true);
		expect(customizationEnabledFor("owner@example.test", someone)).toBe(false);
	});

	it("never matches an id by case or by a prefix", () => {
		expect(customizationEnabledFor("OWNER-ID", owner)).toBe(false);
		expect(customizationEnabledFor("owner", owner)).toBe(false);
		expect(customizationEnabledFor("owner-id", { id: "owner-id-2" })).toBe(
			false,
		);
	});
});
