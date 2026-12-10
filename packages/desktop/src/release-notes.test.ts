import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// The script is plain JavaScript (the release job has no node_modules).
const script = path.resolve(
	import.meta.dirname,
	"../../../scripts/desktop-release-notes.mjs",
);
type Notes = {
	releaseNotes(markdown: string, version: string): string | null;
	versionOf(argument: string): string;
};
const loaded = (await import(script)) as Notes;

const CHANGELOG = `# Changelog

## [Unreleased]

### Added
- Not released yet.

## [0.2.0-beta.1] - 2026-12-10

### Added
- Local chats.
- Import of coding-agent sessions.

### Fixed
- A stopped request is not run again.

## [0.1.0] - 2026-11-01

- First build.
`;

it("takes a tag or a bare version", () => {
	expect(loaded.versionOf("desktop-v0.2.0-beta.1")).toBe("0.2.0-beta.1");
	expect(loaded.versionOf("v0.2.0")).toBe("0.2.0");
	expect(loaded.versionOf(" 0.2.0 ")).toBe("0.2.0");
});

it("prints one version's section without its heading and not the next one", () => {
	const notes = loaded.releaseNotes(CHANGELOG, "desktop-v0.2.0-beta.1");
	expect(notes).toContain("### Added\n- Local chats.");
	expect(notes).toContain("- A stopped request is not run again.");
	expect(notes).not.toContain("First build");
	expect(notes).not.toContain("Not released yet");
	expect(notes).not.toContain("## [0.2.0-beta.1]");
});

it("has nothing for a version without a section, so the workflow keeps its fallback", () => {
	expect(loaded.releaseNotes(CHANGELOG, "0.3.0")).toBeNull();
	expect(loaded.releaseNotes(CHANGELOG, "")).toBeNull();
	expect(loaded.releaseNotes("## [0.2.0]\n\n", "0.2.0")).toBeNull();
});

it("exits 1 with no output for a missing version when run as a script", () => {
	let status = 0;
	try {
		execFileSync("node", [script, "9.9.9"], { stdio: "pipe" });
	} catch (error) {
		status = (error as { status?: number }).status ?? -1;
	}
	expect(status).toBe(1);
});

it("prints the newest section of the real changelog as release notes (Unreleased while one is open, else the latest version)", () => {
	const changelog = fs.readFileSync(
		path.resolve(import.meta.dirname, "../CHANGELOG.md"),
		"utf8",
	);
	const top = changelog.match(/^##\s+\[?([^\]\s]+)\]?/m)?.[1];
	expect(top).toBeTruthy();
	const out = execFileSync("node", [script, String(top)], {
		stdio: "pipe",
	}).toString();
	expect(out.length).toBeGreaterThan(20);
});
