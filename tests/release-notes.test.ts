import { describe, expect, it } from "vitest";
import {
	deployTag,
	parseSubject,
	releaseNotes,
} from "../scripts/release-notes";

describe("release notes", () => {
	it("splits a trailing pull request number off a commit subject", () => {
		expect(parseSubject("Sign-in rain: a line a second (#267)")).toEqual({
			text: "Sign-in rain: a line a second",
			pr: 267,
		});
		expect(parseSubject("No pull request here")).toEqual({
			text: "No pull request here",
			pr: null,
		});
	});

	it("lists merged pull requests in the order given (newest first) and counts the rest", () => {
		const notes = releaseNotes({
			title: "Production deploy",
			build: "da34a1cfd8c1",
			commits: [
				{ sha: "bbb22222", subject: "Second change (#2)" },
				{ sha: "aaa11111", subject: "First change (#1)" },
				{ sha: "ccc33333", subject: "Direct commit without a number" },
			],
			repo: "y-times-y/ytimesy",
		});
		expect(notes).toContain("Production deploy");
		expect(notes).toContain("da34a1cfd8c1");
		expect(notes.indexOf("Second change")).toBeLessThan(
			notes.indexOf("First change"),
		);
		expect(notes).toContain(
			"[#2](https://github.com/y-times-y/ytimesy/pull/2)",
		);
		expect(notes).toContain("1 commit without a pull request");
	});

	it("says so when nothing changed", () => {
		expect(
			releaseNotes({ title: "t", build: "b", commits: [], repo: "o/r" }),
		).toContain("No changes");
	});

	it("names a production deploy tag from the date and the build", () => {
		expect(deployTag(new Date("2026-12-08T17:10:00Z"), "da34a1cfd8c1")).toBe(
			"deploy-2026-12-08-da34a1cfd8c1",
		);
	});
});
