import { describe, expect, it } from "vitest";
import {
	forkDecision,
	machinesOverSavedCap,
	PLATFORM_LIMITS,
	runningDecision,
	savedMachineCap,
	storageEstimate,
	userUsageLine,
} from "./platform-limits";

describe("savedMachineCap", () => {
	it.each([
		[1, 40],
		[4, 40],
		[10, 19],
		[30, 6],
		[100, 1],
	])("%s active users get %s saved machines each", (users, cap) => {
		expect(savedMachineCap(users)).toBe(cap);
	});
	it("never divides by zero", () => {
		expect(savedMachineCap(0)).toBe(40);
	});
});

describe("runningDecision", () => {
	it("starts up to the base of 4 even when the platform is busy, leaving the reserve", () => {
		expect(runningDecision({ userRunning: 3, platformRunning: 35 })).toBe(
			"start",
		);
		expect(runningDecision({ userRunning: 3, platformRunning: 36 })).toBe(
			"queue",
		);
	});
	it("bursts to 12 only while the platform is under 32 running", () => {
		expect(runningDecision({ userRunning: 8, platformRunning: 31 })).toBe(
			"start",
		);
		expect(runningDecision({ userRunning: 8, platformRunning: 32 })).toBe(
			"queue",
		);
		expect(runningDecision({ userRunning: 12, platformRunning: 31 })).toBe(
			"queue",
		);
	});
	it("reaches the hard cap of 20 only when the platform is under 24, and never beyond", () => {
		expect(runningDecision({ userRunning: 15, platformRunning: 23 })).toBe(
			"start",
		);
		expect(runningDecision({ userRunning: 15, platformRunning: 24 })).toBe(
			"queue",
		);
		expect(runningDecision({ userRunning: 20, platformRunning: 0 })).toBe(
			"queue",
		);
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
		[1, 40, 640],
		[10, 19, 3040],
		[30, 6, 2880],
		[100, 1, 1600],
	])("%s users", (users, perUser, gib) => {
		const estimate = storageEstimate(users);
		expect(estimate.savedPerUser).toBe(perUser);
		expect(estimate.machines).toBe(users * perUser);
		expect(estimate.gib).toBe(users * perUser * 16);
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
			"user ab12cd34: running 2 (cap 20) (8/48 vCPU, 24/96 GiB RAM), sizes medium 1 large 1, saved 17 (cap 40 at 1 active user), 272 GiB",
		);
	});
	it("reports running, saved and GiB for one hashed user", () => {
		expect(userUsageLine("ab12cd34", { running: 2, saved: 17, gib: 272 })).toBe(
			"user ab12cd34: running 2 (cap 20), saved 17 (cap 40 at 1 active user), 272 GiB",
		);
	});
});
