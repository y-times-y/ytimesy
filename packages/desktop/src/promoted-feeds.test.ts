import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
// @ts-expect-error plain JavaScript for a job without node_modules
import { promotedFeeds } from "../../../scripts/desktop-feeds.mjs";

it("a stable version reaches early access too, so no app is left on an old beta", () => {
	expect(promotedFeeds("0.2.0", "stable", "0.2.0-beta.15")).toEqual([
		"stable",
		"beta",
	]);
	expect(promotedFeeds("0.2.1", "stable", null)).toEqual(["stable", "beta"]);
});

it("does not take early access back when it already has something newer", () => {
	expect(promotedFeeds("0.2.1", "stable", "0.2.2-beta.1")).toEqual(["stable"]);
	expect(promotedFeeds("0.2.1", "stable", "0.2.1-beta.10")).toEqual([
		"stable",
		"beta",
	]);
	// A rollback of Stable.
	expect(promotedFeeds("0.2.0-beta.15", "stable", "0.2.0")).toEqual(["stable"]);
});

it("an early access version goes only to the people who asked for it", () => {
	expect(promotedFeeds("0.2.1-beta.1", "beta", "0.2.0")).toEqual(["beta"]);
	const workflow = readFileSync(".github/workflows/desktop.yml", "utf8");
	expect(workflow).toContain("node scripts/desktop-feeds.mjs");
	expect(workflow).not.toContain('channels="stable beta"');
});
