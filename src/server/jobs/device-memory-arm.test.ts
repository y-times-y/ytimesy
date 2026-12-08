import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { devIndexArm } from "./device-memory";

describe("the dev memory measurement arm", () => {
	it("is off unless the environment names one", () => {
		expect(devIndexArm({})).toBeUndefined();
		expect(devIndexArm({ YTIMESY_DEV_MEMORY_ARM: "nonsense" })).toBeUndefined();
	});

	it("names the short and fallback arms", () => {
		expect(devIndexArm({ YTIMESY_DEV_MEMORY_ARM: "short" })).toEqual({
			kind: "short",
		});
		expect(devIndexArm({ YTIMESY_DEV_MEMORY_ARM: "fallback" })).toEqual({
			kind: "fallback",
		});
	});

	it("reads fixed lines per request from a file", () => {
		const file = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "yt-arm-")),
			"fixed.json",
		);
		fs.writeFileSync(
			file,
			JSON.stringify({ "which client": ["Use the standard library"] }),
		);
		const arm = devIndexArm({ YTIMESY_DEV_MEMORY_ARM: `fixed:${file}` });
		if (arm?.kind !== "fixed") throw new Error("expected the fixed arm");
		expect(arm.lines("Which client should I use? which client")).toEqual([
			"Use the standard library",
		]);
		expect(arm.lines("something else")).toEqual([]);
		expect(arm.lines(null)).toEqual([]);
		fs.rmSync(path.dirname(file), { recursive: true, force: true });
	});
});
