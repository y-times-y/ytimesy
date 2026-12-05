import { describe, expect, it } from "vitest";
import { PLATFORM_LIMITS } from "./platform-limits";
import {
	IDLE_WORKSPACE_HOURS,
	leastRecentlyUsedEviction,
	needsLeastRecentlyUsedEviction,
	storageAlert,
	storageLevel,
	storageUsage,
} from "./storage-retention";

const vm = (storage: number) => ({ resources: { storage } });

describe("storageUsage", () => {
	it("adds every machine's disk; snapshots are not counted (their size is not exposed) and the basis says so", () => {
		const usage = storageUsage([vm(32768), vm(16384)], 24, 3125);
		expect(usage.usedGiB).toBe(32 + 16);
		expect(usage.fraction).toBeCloseTo(48 / 3125);
		expect(usage.basis).toContain("24 snapshots");
		expect(usage.basis).toContain("does not expose snapshot size");
	});
});

describe("storageLevel", () => {
	it.each([
		[0.5, "ok"],
		[0.8, "warn-80"],
		[0.899, "warn-80"],
		[0.9, "warn-90"],
		[0.949, "warn-90"],
		[0.95, "full"],
		[1.2, "full"],
	] as const)("%s is %s", (fraction, level) => {
		expect(storageLevel(fraction)).toBe(level);
	});
});

describe("storageAlert", () => {
	const now = new Date("2026-11-26T10:00:00Z");
	it("says nothing below 80%", () => {
		expect(storageAlert("ok", 100, 3125, now)).toBeNull();
	});
	it("is keyed by level and day so the owner hears once a day", () => {
		const alert = storageAlert("warn-90", 2900, 3125, now);
		expect(alert?.kind).toBe("storage-quota");
		expect(alert?.key).toBe("warn-90:2026-11-26");
		expect(alert?.text).toContain("2900");
	});
	it("names the basis it measured in the email", () => {
		const alert = storageAlert(
			"warn-80",
			2600,
			3125,
			now,
			"2600 GiB of machine disks (measured)",
		);
		expect(alert?.text).toContain("(2600 GiB of machine disks (measured))");
	});
	it("treats the 95% guard as the 90% alert's day key too", () => {
		expect(storageAlert("full", 3000, 3125, now)?.key).toBe("full:2026-11-26");
	});
});

describe("idle window", () => {
	it("is 24 hours", () => {
		expect(IDLE_WORKSPACE_HOURS).toBe(24);
	});
});

describe("leastRecentlyUsedEviction", () => {
	const quotaGiB = 3125;
	const at = (hoursAgo: number) =>
		new Date(Date.UTC(2026, 10, 29) - hoursAgo * 3_600_000).toISOString();
	/** A 32 GiB machine: 69 of them are 70.7% of 3,125 GiB, 68 are 69.6%. */
	const machine = (id: string, state: string, hoursAgo: number) => ({
		id,
		state,
		resources: { storage: 32_768 },
		lastNetworkActivity: at(hoursAgo),
	});
	/** A 1 GiB machine: many of them move the saved count but not the disk. */
	const tiny = (id: string, hoursAgo: number) => ({
		...machine(id, "paused", hoursAgo),
		resources: { storage: 1024 },
	});
	const filler = (count: number) =>
		Array.from({ length: count }, (_, i) => machine(`vm-f${i}`, "paused", 1));
	const checkpointed = (vmId: string) => ({
		vmId,
		checkpointed: true as const,
	});
	const uncheckpointed = (n: number | string) => ({
		vmId: `vm-${n}`,
		checkpointed: false as const,
		sessionsToCapture: [{ user_id: "u1", id: `s${n}` }],
	});
	const olds = (count: number) =>
		Array.from({ length: count }, (_, i) =>
			machine(`vm-${i + 1}`, "paused", 100 * (i + 1)),
		);
	const tinies = (count: number) =>
		Array.from({ length: count }, (_, i) => tiny(`vm-${i + 1}`, i + 1));

	it("does nothing below 70% storage and under 140 saved machines", () => {
		const vms = [...olds(8), ...filler(60)];
		expect(
			leastRecentlyUsedEviction({
				vms,
				snapshotCount: 0,
				quotaGiB,
				candidates: olds(8).map((vm) => checkpointed(vm.id)),
			}),
		).toEqual({ evict: [], capture: [] });
	});

	it("at 70% evicts the least recently used paused, checkpointed machines until under 60%", () => {
		// 69 x 32 = 2,208 GiB (70.7%); under 60% (1,875 GiB) needs 58 machines, so 11 go.
		const vms = [...olds(11), ...filler(58)];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: olds(11).map((vm) => checkpointed(vm.id)),
		});
		expect(plan.evict).toEqual(
			[11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `vm-${n}`),
		);
		expect(plan.capture).toEqual([]);
	});

	it("at 140 saved machines evicts until under 120, even with disk to spare", () => {
		const vms = tinies(PLATFORM_LIMITS.lruEvictAtSavedMachines);
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: vms.map((vm) => checkpointed(vm.id)),
		});
		// 140 saved; under 120 means 119, so 21 go: the oldest (highest hours ago).
		expect(plan.evict).toHaveLength(21);
		expect(plan.evict[0]).toBe("vm-140");
	});

	it("does not start at 139 saved machines", () => {
		const vms = tinies(PLATFORM_LIMITS.lruEvictAtSavedMachines - 1);
		expect(
			leastRecentlyUsedEviction({
				vms,
				snapshotCount: 0,
				quotaGiB,
				candidates: vms.map((vm) => checkpointed(vm.id)),
			}),
		).toEqual({ evict: [], capture: [] });
	});

	it("deletes at most lruEvictDeletesPerRun machines in one run, oldest first", () => {
		const vms = tinies(200);
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: vms.map((vm) => checkpointed(vm.id)),
		});
		expect(PLATFORM_LIMITS.lruEvictDeletesPerRun).toBe(40);
		expect(plan.evict).toHaveLength(40);
		expect(plan.evict[0]).toBe("vm-200");
		expect(plan.evict[39]).toBe("vm-161");
	});

	it("never names a running machine or one the database did not name, and treats unknown activity as the oldest", () => {
		const vms = [
			...filler(65),
			machine("vm-running", "running", 900),
			machine("vm-unlisted", "paused", 800),
			{ ...machine("vm-unknown", "paused", 0), lastNetworkActivity: null },
			machine("vm-ok", "paused", 10),
			...olds(0),
		];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [
				checkpointed("vm-running"),
				checkpointed("vm-ok"),
				checkpointed("vm-unknown"),
				...filler(65).map((vm) => checkpointed(vm.id)),
			],
		});
		expect(plan.evict.slice(0, 2)).toEqual(["vm-unknown", "vm-ok"]);
		expect(plan.evict).not.toContain("vm-running");
		expect(plan.evict).not.toContain("vm-unlisted");
	});

	it("captures a candidate without a current checkpoint instead of deleting it, and counts it toward the target", () => {
		// 69 machines: 11 must go. The oldest has no checkpoint: capture it, evict the next 10.
		const vms = [...olds(11), ...filler(58)];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [
				uncheckpointed(11),
				...olds(10).map((vm) => checkpointed(vm.id)),
			],
		});
		expect(plan.capture).toEqual([{ user_id: "u1", id: "s11" }]);
		expect(plan.evict).toEqual(
			[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `vm-${n}`),
		);
	});

	it("wakes at most lruEvictCapturesPerRun machines to capture per run (10); past that it evicts the next checkpointed ones", () => {
		const vms = tinies(200);
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			// The 15 oldest have no checkpoint, the rest do.
			candidates: vms.map((vm, i) =>
				i >= 185 ? uncheckpointed(i + 1) : checkpointed(vm.id),
			),
		});
		expect(PLATFORM_LIMITS.lruEvictCapturesPerRun).toBe(10);
		expect(plan.capture).toHaveLength(10);
		expect(plan.capture.map((c) => c.id)).toEqual(
			Array.from({ length: 10 }, (_, k) => `s${200 - k}`),
		);
		// Captures count toward the target but not the delete cap.
		expect(plan.evict).toHaveLength(40);
		expect(plan.evict).not.toContain("vm-200");
		expect(plan.evict).not.toContain("vm-190");
	});

	it("never deletes an uncheckpointed machine, whatever the pressure", () => {
		const vms = tinies(200);
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: vms.map((vm, i) =>
				i % 2
					? uncheckpointed(i + 1)
					: {
							vmId: vm.id,
							checkpointed: false as const,
							sessionsToCapture: [],
						},
			),
		});
		expect(plan.evict).toEqual([]);
	});

	it("with deleteOnly it deletes the checkpointed and captures nothing", () => {
		const vms = tinies(200);
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			deleteOnly: true,
			candidates: vms.map((vm, i) =>
				i >= 185 ? uncheckpointed(i + 1) : checkpointed(vm.id),
			),
		});
		expect(plan.capture).toEqual([]);
		expect(plan.evict).toHaveLength(40);
		expect(plan.evict[0]).toBe("vm-185");
	});

	it("skips a candidate with nothing it can capture (every session backing off)", () => {
		const vms = [
			...filler(67),
			machine("vm-stuck", "paused", 900),
			machine("vm-ok", "paused", 10),
		];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [
				{ vmId: "vm-stuck", checkpointed: false, sessionsToCapture: [] },
				checkpointed("vm-ok"),
			],
		});
		expect(plan.evict).toEqual(["vm-ok"]);
		expect(plan.capture).toEqual([]);
	});
});

describe("needsLeastRecentlyUsedEviction", () => {
	it("is true at 70% storage or 140 saved machines, false just under both", () => {
		const base = { snapshotCount: 0, quotaGiB: 3125 };
		const big = (n: number) =>
			Array.from({ length: n }, () => ({
				id: "x",
				state: "paused",
				resources: { storage: 32_768 },
			}));
		expect(needsLeastRecentlyUsedEviction({ ...base, vms: big(68) })).toBe(
			false,
		);
		expect(needsLeastRecentlyUsedEviction({ ...base, vms: big(69) })).toBe(
			true,
		);
		const tiny = (n: number) =>
			Array.from({ length: n }, () => ({
				id: "x",
				state: "paused",
				resources: { storage: 1024 },
			}));
		expect(needsLeastRecentlyUsedEviction({ ...base, vms: tiny(139) })).toBe(
			false,
		);
		expect(needsLeastRecentlyUsedEviction({ ...base, vms: tiny(140) })).toBe(
			true,
		);
	});
});

describe("eviction thresholds", () => {
	it("start at 70% or 140 saved, stop under 60% and 120 saved, well below the 90% alert and the 95% guard and the 200 machine cap", () => {
		expect(PLATFORM_LIMITS.lruEvictAtStorageFraction).toBe(0.7);
		expect(PLATFORM_LIMITS.lruEvictToStorageFraction).toBe(0.6);
		expect(PLATFORM_LIMITS.lruEvictAtSavedMachines).toBe(140);
		expect(PLATFORM_LIMITS.lruEvictToSavedMachines).toBe(120);
		expect(PLATFORM_LIMITS.lruEvictAtSavedMachines).toBeLessThan(
			PLATFORM_LIMITS.savedPool,
		);
		expect(storageLevel(PLATFORM_LIMITS.lruEvictAtStorageFraction)).toBe("ok");
	});
});
