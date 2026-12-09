import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { autoSources, readAutoRecord, writeAutoRecord } from "./auto-logins.ts";
import type { DetectedLogins } from "./logins.ts";

const logins = (over: Partial<DetectedLogins> = {}): DetectedLogins => ({
	codexCli: { version: "1", login: true },
	grokCli: { version: "1", login: true },
	xaiEnvKey: false,
	...over,
});

describe("logins the app takes into use by itself", () => {
	it("adopts a Codex and a Grok login that are found and not in use", () => {
		expect(autoSources(logins(), [], {})).toEqual(["codex-cli", "grok-cli"]);
	});
	it("skips what is in use already or was tried before", () => {
		expect(autoSources(logins(), ["codex"], {})).toEqual(["grok-cli"]);
		expect(autoSources(logins(), [], { "codex-cli": true })).toEqual([
			"grok-cli",
		]);
		expect(autoSources(logins(), ["codex", "xai"], {})).toEqual([]);
	});
	it("skips a login that is not there, and never adopts an API key", () => {
		expect(
			autoSources(
				logins({
					codexCli: { version: null, login: false },
					grokCli: { version: null, login: false },
					xaiEnvKey: true,
				}),
				[],
				{},
			),
		).toEqual([]);
	});
	it("remembers what was tried, so signing out keeps it out", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-auto-"));
		expect(readAutoRecord(dir)).toEqual({});
		writeAutoRecord(dir, { "codex-cli": true });
		expect(readAutoRecord(dir)).toEqual({ "codex-cli": true });
		fs.writeFileSync(path.join(dir, "auto-logins.json"), "not json");
		expect(readAutoRecord(dir)).toEqual({});
		fs.rmSync(dir, { recursive: true, force: true });
	});
});
