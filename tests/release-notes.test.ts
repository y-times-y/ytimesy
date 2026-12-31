import { describe, expect, it } from "vitest";
import {
	commitSubject,
	deployTag,
	nextVersion,
	parseSubject,
	releaseNotes,
	versionTitle,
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

	it("numbers the next version after the highest one, whatever order and other tags are given", () => {
		expect(
			nextVersion([
				"v0.0.9",
				"v0.0.27",
				"desktop-v0.2.0",
				"v0.0.3",
				"deploy-x",
			]),
		).toEqual({ previous: "v0.0.27", next: "v0.0.28" });
		expect(nextVersion(["v0.1.4", "v0.0.99"])).toEqual({
			previous: "v0.1.4",
			next: "v0.1.5",
		});
		expect(nextVersion(["desktop-v0.2.0"])).toBeNull();
	});

	it("titles a version by its newest change and how many came with it", () => {
		const commit = (subject: string) => ({ sha: "a", subject });
		expect(
			versionTitle("v0.0.28", [commit("Chats wake themselves (#578)")]),
		).toBe("v0.0.28: Chats wake themselves");
		expect(
			versionTitle("v0.0.28", [
				commit("A commit of its own"),
				commit("Chats wake themselves (#578)"),
				commit("Another (#2)"),
			]),
		).toBe("v0.0.28: Chats wake themselves, and 2 more");
		expect(
			versionTitle("v0.0.28", [commit(`${"word ".repeat(60)}(#1)`)]).length,
		).toBeLessThanOrEqual(120);
	});

	it("reads a merge commit as its pull request's title", () => {
		expect(
			commitSubject(
				"Merge pull request #561 from y-times-y/mobile-app",
				"A native phone app\n\nMore words",
			),
		).toBe("A native phone app (#561)");
		expect(commitSubject("Merge pull request #5 from a/b", "")).toBe(
			"Merge pull request #5 from a/b (#5)",
		);
		expect(commitSubject("Fix (#7)", "body")).toBe("Fix (#7)");
	});

	it("names a production deploy tag from the date and the build", () => {
		expect(deployTag(new Date("2026-12-08T17:10:00Z"), "da34a1cfd8c1")).toBe(
			"deploy-2026-12-08-da34a1cfd8c1",
		);
	});
});
