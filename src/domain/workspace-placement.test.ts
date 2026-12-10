import { describe, expect, it } from "vitest";
import {
	ec2Blocker,
	ec2DailySpendUsd,
	estimateFreestyleLoad,
	type PlacementInput,
	placeWorkspace,
	runningCountForPlacement,
	WORKSPACE_OVERFLOW,
} from "./workspace-placement";

describe("runningCountForPlacement", () => {
	it("keeps a fresh count as is", () => {
		expect(runningCountForPlacement(35, 30_000)).toEqual({
			platformRunning: 35,
			staleNearCap: false,
		});
	});
	it("raises a stale count at or above 30 to the soft cap, never lowers one above it", () => {
		expect(runningCountForPlacement(30, 120_000)).toEqual({
			platformRunning: WORKSPACE_OVERFLOW.freestyleSoftCap,
			staleNearCap: true,
		});
		expect(runningCountForPlacement(39, 120_000).platformRunning).toBe(39);
	});
	it("leaves a stale count under 30 alone", () => {
		expect(runningCountForPlacement(29, 600_000)).toEqual({
			platformRunning: 29,
			staleNearCap: false,
		});
	});
});

describe("runningCountForPlacement with reservations", () => {
	it("adds the placements made since the observation to the observed count", () => {
		expect(runningCountForPlacement(30, 10_000, 4).platformRunning).toBe(34);
	});
	it("adds them to a stale count after the near-cap raise too", () => {
		expect(runningCountForPlacement(30, 120_000, 5).platformRunning).toBe(41);
	});
	it("crosses the soft cap exactly at the boundary", () => {
		const place = (reserved: number) =>
			placeWorkspace({
				platformRunning: runningCountForPlacement(35, 0, reserved)
					.platformRunning,
				storage: "ok",
				userDecision: "start",
				userRunningTotal: 0,
				ec2: {
					enabled: true,
					userAllowed: true,
					healthy: true,
					spentTodayUsd: 0,
				},
			}).provider;
		expect(place(0)).toBe("freestyle");
		expect(place(1)).toBe("ec2");
	});
});

const ec2Ready = {
	enabled: true,
	userAllowed: true,
	healthy: true,
	spentTodayUsd: 0,
} as const;

const base: PlacementInput = {
	platformRunning: 10,
	storage: "ok",
	userDecision: "start",
	userRunningTotal: 1,
	ec2: ec2Ready,
};

describe("placeWorkspace", () => {
	it("starts on Freestyle while it has room", () => {
		expect(placeWorkspace(base)).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
	});

	it("overflows to EC2 at the soft cap (36 of 40 running), before Freestyle refuses", () => {
		expect(
			placeWorkspace({
				...base,
				platformRunning: WORKSPACE_OVERFLOW.freestyleSoftCap,
			}),
		).toEqual({ provider: "ec2", reason: "freestyle-running" });
		expect(
			placeWorkspace({
				...base,
				platformRunning: WORKSPACE_OVERFLOW.freestyleSoftCap - 1,
			}),
		).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
	});

	it("overflows to EC2 when the disk guard trips", () => {
		expect(placeWorkspace({ ...base, storage: "full" })).toEqual({
			provider: "ec2",
			reason: "freestyle-storage",
		});
	});

	it("overflows a user's burst instead of showing them a queue", () => {
		expect(placeWorkspace({ ...base, userDecision: "queue" })).toEqual({
			provider: "ec2",
			reason: "user-burst",
		});
	});

	it("keeps today's calm queue when EC2 cannot take it", () => {
		const full = { ...base, platformRunning: 39 };
		for (const ec2 of [
			{ ...ec2Ready, enabled: false },
			{ ...ec2Ready, userAllowed: false },
			{ ...ec2Ready, healthy: false },
			{ ...ec2Ready, spentTodayUsd: WORKSPACE_OVERFLOW.ec2DailyBudgetUsd },
		]) {
			expect(placeWorkspace({ ...full, ec2 })).toEqual({
				provider: "freestyle",
				reason: "ec2-unavailable",
			});
			expect(placeWorkspace({ ...base, storage: "full", ec2 })).toEqual({
				provider: "queue",
				reason: "freestyle-storage",
			});
			expect(placeWorkspace({ ...base, userDecision: "queue", ec2 })).toEqual({
				provider: "queue",
				reason: "user-burst",
			});
		}
	});

	it("never blocks on missing bookkeeping: an unknown reading starts on Freestyle", () => {
		expect(
			placeWorkspace({ ...base, platformRunning: null, storage: null }),
		).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
	});

	it("holds a single user above the abuse ceiling across both providers", () => {
		expect(
			placeWorkspace({
				...base,
				userRunningTotal: WORKSPACE_OVERFLOW.userRunningCeiling,
			}),
		).toEqual({ provider: "queue", reason: "user-ceiling" });
	});

	it("takes the ceiling as a setting (a load test runs many machines from one account); the default stays", () => {
		const forty = WORKSPACE_OVERFLOW.userRunningCeiling;
		expect(
			placeWorkspace({
				...base,
				userRunningTotal: forty,
				userRunningCeiling: 150,
			}).provider,
		).not.toBe("queue");
		expect(
			placeWorkspace({
				...base,
				userRunningTotal: 150,
				userRunningCeiling: 150,
			}),
		).toEqual({ provider: "queue", reason: "user-ceiling" });
	});
});

describe("placeWorkspace: owner trial (prefer EC2)", () => {
	const preferred = { ...ec2Ready, preferred: true } as const;

	it("starts a preferred user's new workspace on EC2 even with Freestyle idle", () => {
		expect(
			placeWorkspace({ ...base, platformRunning: 3, ec2: preferred }),
		).toEqual({
			provider: "ec2",
			reason: "owner-trial",
		});
	});

	it("falls back to Freestyle when EC2 is unhealthy, off, not allowed or over budget, and says which", () => {
		for (const [ec2, reason] of [
			[{ ...preferred, healthy: false }, "ec2-unhealthy"],
			[{ ...preferred, enabled: false }, "ec2-off"],
			[{ ...preferred, userAllowed: false }, "user-not-in-rollout"],
			[
				{ ...preferred, spentTodayUsd: WORKSPACE_OVERFLOW.ec2DailyBudgetUsd },
				"ec2-over-budget",
			],
			[
				{ ...preferred, spentTodayUsd: Number.POSITIVE_INFINITY },
				"ec2-over-budget",
			],
		] as const) {
			expect(placeWorkspace({ ...base, platformRunning: 3, ec2 })).toEqual({
				provider: "freestyle",
				reason,
			});
		}
	});

	it("never changes a user who is not preferred", () => {
		expect(placeWorkspace({ ...base, platformRunning: 3 })).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
	});

	it("keeps the user ceiling across both providers", () => {
		expect(
			placeWorkspace({
				...base,
				ec2: preferred,
				userRunningTotal: WORKSPACE_OVERFLOW.userRunningCeiling,
			}),
		).toEqual({ provider: "queue", reason: "user-ceiling" });
	});
});

describe("ec2DailySpendUsd", () => {
	it("prices workspace-hours at the host's hourly price shared by its slots", () => {
		// 16 workspaces share a $0.32/h host: 2 workspaces for 3 h cost 6 slot-hours.
		expect(
			ec2DailySpendUsd({ slotHours: 6, hostHourlyUsd: 0.32, slotsPerHost: 16 }),
		).toBeCloseTo(0.12, 5);
	});

	it("counts at least the warm host while one is running", () => {
		expect(
			ec2DailySpendUsd({
				slotHours: 1,
				hostHourlyUsd: 0.32,
				slotsPerHost: 16,
				hostHours: 10,
			}),
		).toBeCloseTo(3.2, 5);
	});
});

it("prices and sizes EC2 placement as the host fleet and host agent are built", async () => {
	const { readFileSync } = await import("node:fs");
	const fleet = readFileSync(
		"infra/alchemy/src/workspace-host-fleet.ts",
		"utf8",
	);
	// The Firecracker group is the EC2 fleet: one bare-metal m7i.metal-24xl (96 vCPU, 384 GiB) with its disks.
	expect(fleet).toContain(`hourlyUsd: ${WORKSPACE_OVERFLOW.ec2HostHourlyUsd},`);
	expect(fleet).toContain('instanceType: "m7i.metal-24xl"');
	// One metal host's whole day stays under the daily budget, or a host awake past ~16 hours would block placement.
	expect(WORKSPACE_OVERFLOW.ec2HostHourlyUsd * 24).toBeLessThan(
		WORKSPACE_OVERFLOW.ec2DailyBudgetUsd,
	);
	// 384 GiB, about 377 seen by Linux. The slots counted for spend must be what admission really gives
	// (infra/workspace-host/firecracker-memory.mjs: 8% host reserve, 900 MiB per workspace).
	const seenMiB = 377 * 1024;
	const admitted = Math.floor((seenMiB - Math.round(seenMiB * 0.08)) / 900);
	expect(WORKSPACE_OVERFLOW.ec2SlotsPerHost).toBeLessThanOrEqual(admitted);
	expect(WORKSPACE_OVERFLOW.ec2SlotsPerHost).toBeGreaterThanOrEqual(385);
});

describe("the EC2 daily budget is a setting", () => {
	const ready = { enabled: true, userAllowed: true, healthy: true };
	it("blocks at the default budget and not at a raised one", () => {
		expect(ec2Blocker({ ...ready, spentTodayUsd: 135 })).toBe(
			"ec2-over-budget",
		);
		// A metal host awake 24 hours (~$120) is within the default budget.
		expect(ec2Blocker({ ...ready, spentTodayUsd: 121 })).toBeNull();
		expect(
			ec2Blocker({ ...ready, spentTodayUsd: 135, dailyBudgetUsd: 150 }),
		).toBeNull();
		expect(
			ec2Blocker({ ...ready, spentTodayUsd: 151, dailyBudgetUsd: 150 }),
		).toBe("ec2-over-budget");
	});
});

describe("capacity overflow (storage 55 percent, 100 machines)", () => {
	it("overflows at 55 percent of the disk, not at 54", () => {
		expect(placeWorkspace({ ...base, storageFraction: 0.54 })).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
		expect(placeWorkspace({ ...base, storageFraction: 0.55 })).toEqual({
			provider: "ec2",
			reason: "freestyle-storage-high",
		});
	});

	it("overflows at 100 machines in total, not at 99", () => {
		expect(placeWorkspace({ ...base, totalMachines: 99 }).provider).toBe(
			"freestyle",
		);
		expect(placeWorkspace({ ...base, totalMachines: 100 })).toEqual({
			provider: "ec2",
			reason: "freestyle-machines",
		});
	});

	it("overflows to EC2 once today's Freestyle allowance is spent, and stays on Freestyle when EC2 cannot take it", () => {
		expect(placeWorkspace({ ...base, freestyleAllowanceSpent: false })).toEqual(
			{ provider: "freestyle", reason: "freestyle-has-room" },
		);
		expect(placeWorkspace({ ...base, freestyleAllowanceSpent: true })).toEqual({
			provider: "ec2",
			reason: "freestyle-allowance",
		});
		expect(
			placeWorkspace({
				...base,
				freestyleAllowanceSpent: true,
				ec2: { ...ec2Ready, enabled: false },
			}),
		).toEqual({ provider: "freestyle", reason: "ec2-unavailable" });
	});

	it("keeps serving from Freestyle when EC2 cannot take it", () => {
		for (const ec2 of [
			{ ...ec2Ready, enabled: false },
			{ ...ec2Ready, healthy: false },
			{ ...ec2Ready, spentTodayUsd: 999 },
		]) {
			expect(placeWorkspace({ ...base, ec2, storageFraction: 0.8 })).toEqual({
				provider: "freestyle",
				reason: "ec2-unavailable",
			});
			expect(placeWorkspace({ ...base, ec2, totalMachines: 190 })).toEqual({
				provider: "freestyle",
				reason: "ec2-unavailable",
			});
		}
	});

	it("still queues at the 95 percent full level when EC2 cannot take it", () => {
		expect(
			placeWorkspace({
				...base,
				storage: "full",
				storageFraction: 0.96,
				ec2: { ...ec2Ready, healthy: false },
			}),
		).toEqual({ provider: "queue", reason: "freestyle-storage" });
	});
});

describe("estimateFreestyleLoad", () => {
	it("adds 16 GiB and one machine per reserved placement", () => {
		const load = estimateFreestyleLoad({
			storageFraction: 0.5,
			observedMachines: 100,
			totalMachines: 100,
			reserved: 10,
		});
		expect(load.totalMachines).toBe(110);
		expect(load.storageFraction).toBeCloseTo(0.5 + (10 * 16) / 3125, 10);
	});
	it("counts machines made since the full observation, but never fewer", () => {
		expect(
			estimateFreestyleLoad({
				storageFraction: 0.5,
				observedMachines: 100,
				totalMachines: 120,
				reserved: 0,
			}).storageFraction,
		).toBeCloseTo(0.5 + (20 * 16) / 3125, 10);
		expect(
			estimateFreestyleLoad({
				storageFraction: 0.5,
				observedMachines: 100,
				totalMachines: 80,
				reserved: 0,
			}).storageFraction,
		).toBe(0.5);
	});
	it("keeps unknown readings unknown", () => {
		expect(
			estimateFreestyleLoad({
				storageFraction: null,
				observedMachines: null,
				totalMachines: null,
				reserved: 5,
			}),
		).toEqual({ storageFraction: null, totalMachines: null });
	});
});
