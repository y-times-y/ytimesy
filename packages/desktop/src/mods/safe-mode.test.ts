import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	readSavedSafeMode,
	SAFE_MODE_FLAG,
	safeModeAfterCrash,
	safeModeAtLaunch,
	saveSafeMode,
} from "./safe-mode";

const dirs: string[] = [];
const stateFile = () => {
	const dir = mkdtempSync(path.join(tmpdir(), "safe-mode-"));
	dirs.push(dir);
	return path.join(dir, "mods-state.json");
};
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("safe mode", () => {
	it("is off by default", () => {
		expect(safeModeAtLaunch([], readSavedSafeMode(stateFile()))).toEqual({
			on: false,
			reason: null,
		});
	});

	it("the launch flag turns it on for this launch only", () => {
		const file = stateFile();
		const state = safeModeAtLaunch(
			["x", SAFE_MODE_FLAG],
			readSavedSafeMode(file),
		);
		expect(state).toEqual({ on: true, reason: "flag" });
		saveSafeMode(file, "flag");
		expect(safeModeAtLaunch([], readSavedSafeMode(file)).on).toBe(false);
	});

	it("a choice from the menu or after crashes is kept until turned off", () => {
		const file = stateFile();
		saveSafeMode(file, "crashes");
		expect(safeModeAtLaunch([], readSavedSafeMode(file))).toEqual({
			on: true,
			reason: "crashes",
		});
		saveSafeMode(file, null);
		expect(safeModeAtLaunch([], readSavedSafeMode(file)).on).toBe(false);
	});

	it("a damaged state file means off, never a crash", () => {
		const file = stateFile();
		writeFileSync(file, "{not json");
		expect(readSavedSafeMode(file)).toEqual({ safeMode: null });
	});

	it("turns on after a repeat crash while customizations are on", () => {
		const off = { on: false, reason: null } as const;
		const crashes = [
			{ at: 1000, reason: "crashed" },
			{ at: 5000, reason: "crashed" },
		];
		expect(
			safeModeAfterCrash(crashes, 6000, { safeMode: off, customizations: 2 }),
		).toBe(true);
		// One crash: just reload.
		expect(
			safeModeAfterCrash(crashes.slice(0, 1), 6000, {
				safeMode: off,
				customizations: 2,
			}),
		).toBe(false);
		// Nothing to turn off, or already off: the usual question.
		expect(
			safeModeAfterCrash(crashes, 6000, { safeMode: off, customizations: 0 }),
		).toBe(false);
		expect(
			safeModeAfterCrash(crashes, 6000, {
				safeMode: { on: true, reason: "menu" },
				customizations: 2,
			}),
		).toBe(false);
	});
});
