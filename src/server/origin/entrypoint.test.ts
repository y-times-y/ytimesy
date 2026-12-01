import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { runsAsEntrypoint } from "./entrypoint";

describe("runsAsEntrypoint", () => {
	it("is true for the same file, and for the same file reached through a symlinked directory", () => {
		const root = mkdtempSync(join(tmpdir(), "origin-entry-"));
		const release = join(root, "releases", "abc");
		mkdirSync(release, { recursive: true });
		const file = join(release, "origin.mjs");
		writeFileSync(file, "");
		symlinkSync(release, join(root, "current"));
		const moduleUrl = pathToFileURL(file).href;
		expect(runsAsEntrypoint(moduleUrl, file)).toBe(true);
		// What systemd passes: the symlinked path, while import.meta.url is the real one.
		expect(
			runsAsEntrypoint(moduleUrl, join(root, "current", "origin.mjs")),
		).toBe(true);
	});

	it("is false for a different file, a missing path, or no argument", () => {
		const root = mkdtempSync(join(tmpdir(), "origin-entry-"));
		const a = join(root, "a.mjs");
		const b = join(root, "b.mjs");
		writeFileSync(a, "");
		writeFileSync(b, "");
		expect(runsAsEntrypoint(pathToFileURL(a).href, b)).toBe(false);
		expect(
			runsAsEntrypoint(pathToFileURL(a).href, join(root, "missing.mjs")),
		).toBe(false);
		expect(runsAsEntrypoint(pathToFileURL(a).href, undefined)).toBe(false);
	});
});
