import { describe, expect, it } from "vitest";
import { manualCheckResult } from "./updates.ts";

describe("what a manual Check for Updates says", () => {
	it("says nothing new, with the version, when the app is current", () => {
		expect(manualCheckResult({ kind: "current" }, "0.2.0-beta.1")).toEqual({
			message: "ytimesy is up to date.",
			detail: "Version 0.2.0-beta.1.",
		});
	});
	it("says a failed check out loud", () => {
		expect(
			manualCheckResult({ kind: "failed", message: "net::ERR" }, "0.2.0"),
		).toMatchObject({ message: "Could not check for updates." });
	});
	it("leaves a found update to the update note, and a running check to finish", () => {
		for (const state of [
			{ kind: "ready", version: "0.2.1" },
			{ kind: "downloading", version: "0.2.1" },
			{ kind: "manual", version: "0.2.1" },
			{ kind: "checking" },
			{ kind: "idle" },
		] as const)
			expect(manualCheckResult(state, "0.2.0")).toBeNull();
	});
});
