import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
	failingVersion,
	recordHealthy,
	recordStart,
	releasePage,
} from "./update-health.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-health-"));

it("finds a new version that keeps failing to start, and the one to go back to", () => {
	const folder = temp();
	recordStart(folder, "0.2.0");
	recordHealthy(folder, "0.2.0");
	// The update to 0.3.0 crashes at every start.
	expect(failingVersion(recordStart(folder, "0.3.0"))).toBeNull();
	expect(failingVersion(recordStart(folder, "0.3.0"))).toBeNull();
	expect(failingVersion(recordStart(folder, "0.3.0"))).toEqual({
		failing: "0.3.0",
		lastGood: "0.2.0",
	});
	expect(releasePage("0.2.0")).toBe(
		"https://github.com/y-times-y/ytimesy/releases/tag/desktop-v0.2.0",
	);
	// Once it starts well, it is fine again.
	recordHealthy(folder, "0.3.0");
	expect(failingVersion(recordStart(folder, "0.3.0"))).toBeNull();
});

it("never asks to go back without a good version to go back to", () => {
	const folder = temp();
	for (let i = 0; i < 5; i++)
		expect(failingVersion(recordStart(folder, "0.1.0"))).toBeNull();
	fs.writeFileSync(path.join(folder, "update-health.json"), "junk");
	expect(recordStart(folder, "0.1.0")).toMatchObject({
		starts: 1,
		lastGood: null,
	});
});
