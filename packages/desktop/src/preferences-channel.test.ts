import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	defaultUpdateChannel,
	readPreferences,
	writePreferences,
} from "./preferences.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-pref-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the update channel a build starts on", () => {
	it("a pre-release build follows Beta, a release follows Stable", () => {
		expect(defaultUpdateChannel("0.2.0-beta.1")).toBe("beta");
		expect(defaultUpdateChannel("0.2.0-rc.2")).toBe("beta");
		expect(defaultUpdateChannel("0.2.0")).toBe("stable");
		expect(defaultUpdateChannel("")).toBe("stable");
	});
	it("uses that default only until the person chooses", () => {
		expect(readPreferences(dir, "0.2.0-beta.1").updateChannel).toBe("beta");
		expect(readPreferences(dir, "0.2.0").updateChannel).toBe("stable");
		writePreferences(dir, { updateChannel: "stable" }, "0.2.0-beta.1");
		expect(readPreferences(dir, "0.2.0-beta.1").updateChannel).toBe("stable");
	});
	it("does not save the default as a choice when something else is written", () => {
		writePreferences(dir, { launchAtLogin: true }, "0.2.0-beta.1");
		const saved = JSON.parse(
			fs.readFileSync(path.join(dir, "preferences.json"), "utf8"),
		);
		expect(saved.launchAtLogin).toBe(true);
		expect("updateChannel" in saved).toBe(false);
		// The same folder read by the stable release that follows: Stable.
		expect(readPreferences(dir, "0.2.0").updateChannel).toBe("stable");
	});
});
