import { describe, expect, it } from "vitest";
import { nightlyQaComment, suiteCounts } from "./nightly-qa-summary";

const at = Date.UTC(2026, 11, 13, 11, 40);

describe("the suite's counts", () => {
	it("adds up vitest's Tests lines of the groups", () => {
		expect(
			suiteCounts([
				"...\n      Tests  2 failed | 41 passed (43)\n   Start at",
				" Tests  30 passed | 1 skipped (31)",
			]),
		).toBe("2 failed | 71 passed | 1 skipped (74)");
		expect(suiteCounts([])).toBeNull();
	});
	it("says when a group ran out of time", () => {
		expect(suiteCounts([" Tests  43 passed (43)", "stopped"])).toBe(
			"43 passed (43), 1 of 2 groups did not finish",
		);
		expect(suiteCounts(["stopped"])).toBe("1 of 1 groups did not finish");
	});
});

describe("the morning comment", () => {
	it("is dated in Pacific time, with the suite, the agent's summary and the new drafts", () => {
		const text = nightlyQaComment({
			now: at,
			suite: "failure",
			counts: "1 failed | 42 passed (43)",
			agent: "success",
			reason: "",
			summary: "Tried 6 paths.\nOne bug: archive does nothing in search.",
			pulls: [
				{
					number: 401,
					title: "Journey: archive from search",
					url: "https://x/401",
				},
			],
			runUrl: "https://x/run",
		});
		expect(text.split("\n")[0]).toBe(
			"**Nightly QA, Dec 13, 2026, 3:40 AM PST**",
		);
		expect(text).toContain("Journeys: failed (1 failed | 42 passed (43))");
		expect(text).toContain("One bug: archive does nothing in search.");
		expect(text).toContain("- #401 Journey: archive from search");
		expect(text).toContain("[Run](https://x/run)");
	});

	it("says why the agent did not run, and a summary it did not write", () => {
		const skipped = nightlyQaComment({
			now: at,
			suite: "success",
			counts: "43 passed (43)",
			agent: "skipped",
			reason: "no CLAUDE_CODE_OAUTH_TOKEN secret",
			summary: "",
			pulls: [],
			runUrl: "https://x/run",
		});
		expect(skipped).toContain("Journeys: passed (43 passed (43))");
		expect(skipped).toContain(
			"Agent: did not run (no CLAUDE_CODE_OAUTH_TOKEN secret).",
		);
		expect(skipped).not.toContain("New draft PRs");
		const silent = nightlyQaComment({
			now: at,
			suite: "success",
			counts: null,
			agent: "failure",
			reason: "",
			summary: "",
			pulls: [],
			runUrl: "https://x/run",
		});
		expect(silent).toContain("Agent: stopped without a summary (failure).");
	});

	it("keeps the agent's summary short", () => {
		const text = nightlyQaComment({
			now: at,
			suite: "success",
			counts: null,
			agent: "success",
			reason: "",
			summary: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"),
			pulls: [],
			runUrl: "https://x/run",
		});
		expect(text).toContain("line 11");
		expect(text).not.toContain("line 12");
	});
});
