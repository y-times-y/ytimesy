import { describe, expect, it } from "vitest";
import { PLATFORM_LIMITS } from "./platform-limits";
import {
	IDLE_WORKSPACE_HOURS,
	leastRecentlyUsedEviction,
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
	/** A 32 GiB machine; 88 of them are 90.1% of 3,125 GiB. */
	const machine = (id: string, state: string, hoursAgo: number) => ({
		id,
		state,
		resources: { storage: 32_768 },
		lastNetworkActivity: at(hoursAgo),
	});
	const filler = (count: number) =>
		Array.from({ length: count }, (_, i) => machine(`vm-f${i}`, "paused", 1));
	const checkpointed = (vmId: string) => ({
		vmId,
		checkpointed: true as const,
	});

	it("does nothing below 90% storage and under the saved pool", () => {
		const vms = [machine("vm-old", "paused", 500), ...filler(85)];
		expect(
			leastRecentlyUsedEviction({
				vms,
				snapshotCount: 0,
				quotaGiB,
				candidates: [checkpointed("vm-old")],
			}),
		).toEqual({ evict: [], capture: [] });
	});

	it("at 90% evicts the least recently used paused, checkpointed machines until under 85%", () => {
		// 88 x 32 = 2,816 GiB (90.1%); under 85% (2,656 GiB) needs 83 machines, so 5 go.
		const vms = [
			...filler(80),
			...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
				machine(`vm-${n}`, "paused", 100 * n),
			),
		];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => checkpointed(`vm-${n}`)),
		});
		expect(plan.evict).toEqual(["vm-8", "vm-7", "vm-6", "vm-5", "vm-4"]);
		expect(plan.capture).toEqual([]);
	});

	it("at the saved pool evicts until 10 under it, even with disk to spare", () => {
		const small = (id: string, hoursAgo: number) => ({
			...machine(id, "paused", hoursAgo),
			resources: { storage: 1024 },
		});
		const vms = Array.from({ length: PLATFORM_LIMITS.savedPool }, (_, i) =>
			small(`vm-${i}`, i),
		);
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: vms.map((vm) => checkpointed(vm.id)),
		});
		// 190 saved; under 180 means 179, so 11 go: the oldest (highest hours ago).
		expect(plan.evict).toHaveLength(11);
		expect(plan.evict[0]).toBe(`vm-${PLATFORM_LIMITS.savedPool - 1}`);
	});

	it("never names a running machine or one the database did not name, and treats unknown activity as the oldest", () => {
		const vms = [
			...filler(86),
			machine("vm-running", "running", 900),
			machine("vm-unlisted", "paused", 800),
			{ ...machine("vm-unknown", "paused", 0), lastNetworkActivity: null },
			machine("vm-ok", "paused", 10),
		];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [
				checkpointed("vm-running"),
				checkpointed("vm-ok"),
				checkpointed("vm-unknown"),
			],
		});
		expect(plan.evict).toEqual(["vm-unknown", "vm-ok"]);
	});

	it("captures a candidate without a current checkpoint instead of deleting it, and counts it toward the target", () => {
		// 88 machines: 5 must go. The oldest has no checkpoint: capture it, evict the next 4.
		const sessions = [{ user_id: "u1", id: "s-oldest" }];
		const vms = [
			...filler(80),
			...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
				machine(`vm-${n}`, "paused", 100 * n),
			),
		];
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [
				{ vmId: "vm-8", checkpointed: false, sessionsToCapture: sessions },
				...[1, 2, 3, 4, 5, 6, 7].map((n) => checkpointed(`vm-${n}`)),
			],
		});
		expect(plan.capture).toEqual(sessions);
		expect(plan.evict).toEqual(["vm-7", "vm-6", "vm-5", "vm-4"]);
	});

	it("wakes at most lruEvictCapturesPerRun machines to capture per run; past that it evicts the next checkpointed ones", () => {
		const vms = [
			...filler(80),
			...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
				machine(`vm-${n}`, "paused", 100 * n),
			),
		];
		const uncheckpointed = (n: number) => ({
			vmId: `vm-${n}`,
			checkpointed: false as const,
			sessionsToCapture: [{ user_id: "u1", id: `s${n}` }],
		});
		const plan = leastRecentlyUsedEviction({
			vms,
			snapshotCount: 0,
			quotaGiB,
			candidates: [
				...[8, 7, 6].map(uncheckpointed),
				...[1, 2, 3, 4, 5].map((n) => checkpointed(`vm-${n}`)),
			],
		});
		expect(PLATFORM_LIMITS.lruEvictCapturesPerRun).toBe(2);
		expect(plan.capture.map((s) => s.id)).toEqual(["s8", "s7"]);
		expect(plan.evict).toEqual(["vm-5", "vm-4", "vm-3"]);
	});

	it("skips a candidate with nothing it can capture (every session backing off)", () => {
		const vms = [
			...filler(86),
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

describe("eviction thresholds", () => {
	it("start at 90%, stop under 85% and 10 under the saved pool, below the 95% guard", () => {
		expect(PLATFORM_LIMITS.lruEvictAtStorageFraction).toBe(0.9);
		expect(PLATFORM_LIMITS.lruEvictToStorageFraction).toBe(0.85);
		expect(PLATFORM_LIMITS.lruEvictSavedMargin).toBe(10);
		expect(storageLevel(PLATFORM_LIMITS.lruEvictAtStorageFraction)).not.toBe(
			"full",
		);
	});
});
