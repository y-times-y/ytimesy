import { expect, it } from "vitest";
import { isDatabaseBusy } from "./database-connection-failure";

it("treats pool and connection failures as a busy database", () => {
	for (const message of [
		"Timed out while waiting for an open slot in the pool.",
		"(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15",
		"Connection terminated unexpectedly",
		"Network connection lost.",
		"timeout exceeded when trying to connect",
	])
		expect(isDatabaseBusy(new Error(message))).toBe(true);
});

it("does not hide other errors as a busy database", () => {
	expect(isDatabaseBusy(new Error("Bad credentials"))).toBe(false);
	expect(isDatabaseBusy({ status: 500, message: "GitHub exploded" })).toBe(
		false,
	);
	expect(isDatabaseBusy("nope")).toBe(false);
	expect(isDatabaseBusy(null)).toBe(false);
});
