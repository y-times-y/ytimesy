import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPreferences, writePreferences } from "./preferences.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-pref-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the update channel a build starts on", () => {
	it("is Stable until the person turns on early access, and back when they turn it off", () => {
		expect(readPreferences(dir).updateChannel).toBe("stable");
		writePreferences(dir, { updateChannel: "beta" });
		expect(readPreferences(dir).updateChannel).toBe("beta");
		writePreferences(dir, { updateChannel: "stable" });
		expect(readPreferences(dir).updateChannel).toBe("stable");
	});
	it("does not save the default as a choice when something else is written", () => {
		writePreferences(dir, { launchAtLogin: true });
		const saved = JSON.parse(
			fs.readFileSync(path.join(dir, "preferences.json"), "utf8"),
		);
		expect(saved.launchAtLogin).toBe(true);
		expect("updateChannel" in saved).toBe(false);
		expect(readPreferences(dir).updateChannel).toBe("stable");
	});
});
