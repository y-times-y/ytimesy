import { expect, it } from "vitest";
import { journeySetPattern } from "../e2e/journey-set";

it("runs everything by default and for all", () => {
	expect(journeySetPattern(undefined)).toBeUndefined();
	expect(journeySetPattern("all")).toBeUndefined();
});
it("linux leaves out the @mac journeys, mac keeps only them", () => {
	const linux = new RegExp(journeySetPattern("linux") as string);
	const mac = new RegExp(journeySetPattern("mac") as string);
	expect(linux.test("a person opens a thread")).toBe(true);
	expect(linux.test("@mac the Dock badge shows unseen")).toBe(false);
	expect(linux.test("the Dock badge shows unseen @mac")).toBe(false);
	expect(mac.test("a person opens a thread")).toBe(false);
	expect(mac.test("@mac the Dock badge shows unseen")).toBe(true);
});
it("refuses a set it does not know", () => {
	expect(() => journeySetPattern("windows")).toThrow(/E2E_SET/);
});
