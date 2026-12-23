import { FreestyleApiError } from "freestyle";
import { describe, expect, it } from "vitest";
import { providerSaysGone } from "./machine-gone";

/** Only the provider's own "no such VM" for this very id counts as gone. */
const refused = (status: number, code: string, message = "x") =>
	Object.assign(Object.create(FreestyleApiError.prototype), {
		status,
		code,
		message,
	});
const says = (answer: unknown) =>
	providerSaysGone(async () => {
		throw answer;
	}, 1);

describe("whether a machine no longer exists", () => {
	it("yes, when the provider answers 404 for its id, each time it is asked", async () => {
		let asked = 0;
		expect(
			await providerSaysGone(async () => {
				asked += 1;
				throw refused(404, "NOT_FOUND");
			}, 1),
		).toBe(true);
		expect(asked).toBe(2);
	});
	it("no, when it is there, whatever its state", async () => {
		for (const state of ["running", "paused", "stopped"])
			expect(await providerSaysGone(async () => ({ state }), 1)).toBe(false);
	});
	it("no, when the second answer differs", async () => {
		let asked = 0;
		expect(
			await providerSaysGone(async () => {
				asked += 1;
				if (asked === 1) throw refused(404, "NOT_FOUND");
				return { state: "paused" };
			}, 1),
		).toBe(false);
	});
	it("no, for any other failure, also one that reads like it", async () => {
		for (const answer of [
			refused(401, "UNAUTHORIZED"),
			refused(403, "FORBIDDEN", "not found"),
			refused(429, "LIMIT_EXCEEDED"),
			refused(500, "INTERNAL", "vm deleted"),
			new Error("404 not found"),
			new Error("fetch failed"),
			Object.assign(new Error("not found"), { status: 404 }),
		])
			expect(await says(answer)).toBe(false);
	});
});
