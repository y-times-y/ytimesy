import { describe, expect, it } from "vitest";
import {
	machineHourlyUsd,
	machinePausedMonthlyUsd,
	sizeForJob,
	sizeNeededForCommand,
	stepDownTarget,
	stepUp,
} from "./machine-size-policy";

describe("sizeNeededForCommand", () => {
	it.each([
		"pnpm test",
		"npm run test",
		"npx vitest run",
		"vitest",
		"pnpm build",
		"npx tsc --noEmit -p tsconfig.json",
		"pnpm typecheck",
		"node --import tsx scripts/deploy-production-from-secret.ts --confirm-production",
	])("%s needs a medium machine at least", (command) => {
		expect(sizeNeededForCommand(command)).toBe("medium");
	});
	it.each([
		"git status",
		"rg machineSize src",
		"npx vitest run src/domain/platform-limits.test.ts",
		"pnpm test src/domain/x.test.ts",
		"biome check src/a.ts",
		"pnpm install --frozen-lockfile",
	])("%s runs on any size", (command) => {
		expect(sizeNeededForCommand(command)).toBeNull();
	});
});

describe("sizeForJob", () => {
	it("raises a small thread for a full test run and keeps a larger choice", () => {
		expect(sizeForJob({ chosen: "small", command: "pnpm test" })).toBe(
			"medium",
		);
		expect(sizeForJob({ chosen: "large", command: "pnpm test" })).toBe("large");
	});
	it("steps up one size on memory pressure, capped at the largest", () => {
		expect(sizeForJob({ chosen: "medium", memoryPressure: true })).toBe(
			"large",
		);
		expect(stepUp("extra-large")).toBe("extra-large");
	});
	it("steps back down to the chosen size afterwards, never below it", () => {
		expect(stepDownTarget("small", "medium")).toBe("small");
		expect(stepDownTarget("medium", "medium")).toBeNull();
		expect(stepDownTarget("large", "medium")).toBeNull();
	});
});

describe("costs", () => {
	it("prices a running hour and a paused month per size", () => {
		expect(machineHourlyUsd("small")).toBeCloseTo(0.1322, 3);
		expect(machineHourlyUsd("medium")).toBeCloseTo(0.2645, 3);
		expect(machineHourlyUsd("large")).toBeCloseTo(0.3677, 3);
		// 16 GiB disk plus the saved memory, at the storage rate.
		expect(machinePausedMonthlyUsd("small")).toBeCloseTo(1.24, 2);
		expect(machinePausedMonthlyUsd("medium")).toBeCloseTo(1.49, 2);
		expect(machinePausedMonthlyUsd("large")).toBeCloseTo(1.98, 2);
	});
});
