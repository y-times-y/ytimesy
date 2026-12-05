import { describe, expect, it } from "vitest";
import * as PlatformLimitsModule from "./platform-limits";
import {
	forkDecision,
	machinesOverSavedCap,
	PLATFORM_LIMITS,
	runningDecision,
	storageEstimate,
	userUsageLine,
} from "./platform-limits";

describe("saved machines", () => {
	it("has no per-user quota that shrinks as users join: one generous fixed ceiling", () => {
		expect(PLATFORM_LIMITS.savedPerUserMax).toBe(100);
		expect("savedMachineCap" in PlatformLimitsModule).toBe(false);
	});
});

describe("runningDecision", () => {
	it("starts a user under 20 at any platform load below the cap less the reserve", () => {
		for (const userRunning of [0, 3, 4, 11, 12, 19]) {
			expect(runningDecision({ userRunning, platformRunning: 35 })).toBe(
				"start",
			);
			expect(runningDecision({ userRunning, platformRunning: 36 })).toBe(
				"queue",
			);
		}
	});
	it("queues a user at the flat 20, however empty the platform", () => {
		expect(runningDecision({ userRunning: 20, platformRunning: 0 })).toBe(
			"queue",
		);
		expect(runningDecision({ userRunning: 25, platformRunning: 0 })).toBe(
			"queue",
		);
	});
	it("has no base, burst or platform ceiling tiers", () => {
		const limits: Record<string, unknown> = PLATFORM_LIMITS;
		expect(limits.userRunningBase).toBeUndefined();
		expect(limits.userRunningBurst).toBeUndefined();
		expect(limits.burstPlatformCeiling).toBeUndefined();
		expect(limits.hardPlatformCeiling).toBeUndefined();
		expect(PLATFORM_LIMITS.userRunningHard).toBe(20);
		expect(PLATFORM_LIMITS.userRunningVcpuHard).toBe(48);
		expect(PLATFORM_LIMITS.userRunningMemoryGiBHard).toBe(96);
	});
});

describe("runningDecision counts vCPU and memory", () => {
	it("queues a machine that would pass the user's vCPU or memory budget", () => {
		const base = { userRunning: 2, platformRunning: 10 };
		expect(
			runningDecision({
				...base,
				userVcpu: 44,
				userMemoryGiB: 40,
				candidate: { cpu: 4, memoryGiB: 8 },
			}),
		).toBe("start");
		expect(
			runningDecision({
				...base,
				userVcpu: 46,
				userMemoryGiB: 40,
				candidate: { cpu: 4, memoryGiB: 8 },
			}),
		).toBe("queue");
		expect(
			runningDecision({
				...base,
				userVcpu: 8,
				userMemoryGiB: 92,
				candidate: { cpu: 4, memoryGiB: 8 },
			}),
		).toBe("queue");
	});
	it("without resources it counts machines only, as before", () => {
		expect(runningDecision({ userRunning: 2, platformRunning: 10 })).toBe(
			"start",
		);
	});
});

describe("forkDecision", () => {
	it("starts up to 4 at once, queues beyond, and uses a reader after 8 in one turn", () => {
		expect(forkDecision({ forksRunning: 3, forksThisTurn: 3 })).toBe("start");
		expect(forkDecision({ forksRunning: 4, forksThisTurn: 4 })).toBe("queue");
		expect(forkDecision({ forksRunning: 0, forksThisTurn: 8 })).toBe("reader");
	});
});

describe("machinesOverSavedCap", () => {
	const m = (id: string, ageH: number, settled = true) => ({
		id,
		settledAndPushed: settled,
		lastActiveHoursAgo: ageH,
	});
	it("names the oldest settled, pushed machines beyond the cap, never an active or unpushed one", () => {
		const machines = [
			m("old", 90),
			m("mid", 40),
			m("new", 1),
			m("unpushed", 200, false),
		];
		expect(machinesOverSavedCap(machines, 2)).toEqual(["old", "mid"]);
	});
	it("names nothing when under the cap, and no more than the excess", () => {
		expect(machinesOverSavedCap([m("a", 5)], 3)).toEqual([]);
		expect(machinesOverSavedCap([m("a", 5), m("b", 6), m("c", 7)], 2)).toEqual([
			"c",
		]);
	});
	it("cannot free machines that are not settled and pushed, so it names fewer", () => {
		expect(
			machinesOverSavedCap([m("a", 5, false), m("b", 6, false), m("c", 7)], 1),
		).toEqual(["c"]);
	});
});

describe("storageEstimate on Hobby", () => {
	it.each([
		[1, 100, 1600],
		[1, 100, 1600],
		[2, 190, 3040],
		[30, 190, 3040],
	])("%s users", (users, machines, gib) => {
		const estimate = storageEstimate(users);
		expect(estimate.machines).toBe(machines);
		expect(estimate.gib).toBe(gib);
		expect(estimate.fitsDisk).toBe(true);
		expect(estimate.fitsSavedSlots).toBe(true);
	});
	it("the pool plus templates and the platform reserve stays under the disk cap", () => {
		expect(PLATFORM_LIMITS.savedPool * 16).toBeLessThan(
			PLATFORM_LIMITS.diskGiB,
		);
	});
});

describe("userUsageLine", () => {
	it("adds vCPU, memory and sizes when known", () => {
		expect(
			userUsageLine("ab12cd34", {
				running: 2,
				saved: 17,
				gib: 272,
				vcpu: 8,
				memoryGiB: 24,
				sizes: { medium: 1, large: 1 },
			}),
		).toBe(
			"user ab12cd34: running 2 (cap 20) (8/48 vCPU, 24/96 GiB RAM), sizes medium 1 large 1, saved 17 (cap 100), 272 GiB",
		);
	});
	it("reports running, saved and GiB for one hashed user", () => {
		expect(userUsageLine("ab12cd34", { running: 2, saved: 17, gib: 272 })).toBe(
			"user ab12cd34: running 2 (cap 20), saved 17 (cap 100), 272 GiB",
		);
	});
});
