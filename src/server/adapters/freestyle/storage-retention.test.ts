import { describe, expect, it, vi } from "vitest";
import { sweepEvictionDeleteOnly, sweepStorage } from "./storage-retention";

const DAY = 86_400_000;
const now = new Date("2026-11-26T12:00:00Z");
const vm = (id: string, state: string, idleDays: number) => ({
	id,
	state,
	resources: { storage: 32768 },
	lastNetworkActivity: new Date(now.getTime() - idleDays * DAY).toISOString(),
});

function deps(over: Partial<Parameters<typeof sweepStorage>[0]> = {}) {
	return {
		now,
		quotaGiB: 3125,
		listVms: vi.fn(async () => [
			vm("vm-a", "paused", 8),
			vm("vm-b", "paused", 0.5),
		]),
		snapshotCount: vi.fn(async () => 0),
		idleChatMachines: vi.fn(async () => ["vm-a", "vm-b"]),
		staleBuildMachines: vi.fn(async () => [] as string[]),
		destroyVm: vi.fn(async () => undefined),
		markBuildReleased: vi.fn(async () => undefined),
		alert: vi.fn(async () => undefined),
		...over,
	};
}

describe("sweepStorage", () => {
	it("deletes only machines the database allows AND the provider shows idle for 24 hours", async () => {
		const d = deps();
		const result = await sweepStorage(d);
		expect(d.destroyVm).toHaveBeenCalledTimes(1);
		expect(d.destroyVm).toHaveBeenCalledWith("vm-a");
		expect(result.deletedIdle).toBe(1);
	});

	it("never deletes a running machine or one the database did not name", async () => {
		const d = deps({
			listVms: vi.fn(async () => [
				vm("vm-a", "running", 30),
				vm("vm-z", "paused", 30),
			]),
		});
		await sweepStorage(d);
		expect(d.destroyVm).not.toHaveBeenCalled();
	});

	it("deletes stale build machines and records the release", async () => {
		const d = deps({
			idleChatMachines: vi.fn(async () => []),
			staleBuildMachines: vi.fn(async () => ["vm-b"]),
		});
		const result = await sweepStorage(d);
		expect(d.destroyVm).toHaveBeenCalledWith("vm-b");
		expect(d.markBuildReleased).toHaveBeenCalledWith("vm-b");
		expect(result.deletedBuilds).toBe(1);
	});

	it("one failed delete does not stop the rest", async () => {
		const destroyVm = vi.fn(async (id: string) => {
			if (id === "vm-a") throw new Error("provider down");
		});
		const d = deps({
			listVms: vi.fn(async () => [
				vm("vm-a", "paused", 9),
				vm("vm-c", "paused", 9),
			]),
			idleChatMachines: vi.fn(async () => ["vm-a", "vm-c"]),
			destroyVm,
		});
		const result = await sweepStorage(d);
		expect(destroyVm).toHaveBeenCalledTimes(2);
		expect(result.deletedIdle).toBe(1);
	});

	it("alerts at 90% after the sweep, from the usage that remains", async () => {
		const many = Array.from({ length: 90 }, (_, i) =>
			vm(`vm-${i}`, "paused", 1),
		);
		const d = deps({
			listVms: vi.fn(async () => many),
			idleChatMachines: vi.fn(async () => []),
			quotaGiB: 3125,
		});
		const result = await sweepStorage(d);
		// 90 x 32 GiB = 2880 of 3125 = 92%
		expect(result.level).toBe("warn-90");
		expect(d.alert).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "storage-quota" }),
		);
	});

	it("never fails the job when the alert or a query fails", async () => {
		const d = deps({
			idleChatMachines: vi.fn(async () => {
				throw new Error("db down");
			}),
			alert: vi.fn(async () => {
				throw new Error("mail down");
			}),
		});
		await expect(sweepStorage(d)).resolves.toBeDefined();
	});
});

describe("saved-machine cap", () => {
	it("deletes the machines the cap names, through the same provider-idle-free path, and counts them", async () => {
		const d = deps({
			idleChatMachines: vi.fn(async () => []),
			listVms: vi.fn(async () => [
				vm("vm-old", "paused", 0.1),
				vm("vm-new", "paused", 0.1),
			]),
			overSavedCapMachines: vi.fn(async () => ["vm-old"]),
		});
		const result = await sweepStorage(d);
		expect(d.destroyVm).toHaveBeenCalledWith("vm-old");
		expect(d.destroyVm).not.toHaveBeenCalledWith("vm-new");
		expect(result.deletedOverCap).toBe(1);
	});
	it("never deletes a running machine even when the cap names it", async () => {
		const d = deps({
			idleChatMachines: vi.fn(async () => []),
			listVms: vi.fn(async () => [vm("vm-run", "running", 0.1)]),
			overSavedCapMachines: vi.fn(async () => ["vm-run"]),
		});
		await sweepStorage(d);
		expect(d.destroyVm).not.toHaveBeenCalled();
	});
});

describe("least recently used eviction near the caps", () => {
	/** 88 x 32 GiB = 90.1% of 3,125 GiB: far over 70%, and 30 must go to be under 60%, more than the 8 candidates. */
	const nearFull = () => [
		...Array.from({ length: 80 }, (_, i) => vm(`vm-f${i}`, "paused", 0.01)),
		...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => vm(`vm-${n}`, "paused", n)),
	];

	it("deletes the oldest checkpointed paused machines, never records a build release, and counts them", async () => {
		const destroyVm = vi.fn(async (_id: string) => undefined);
		const d = deps({
			destroyVm,
			listVms: vi.fn(async () => nearFull()),
			idleChatMachines: vi.fn(async () => []),
			evictionCandidates: vi.fn(async () =>
				[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
					vmId: `vm-${n}`,
					checkpointed: true as const,
				})),
			),
		});
		const result = await sweepStorage(d);
		expect(destroyVm.mock.calls.map(([id]) => id)).toEqual([
			"vm-8",
			"vm-7",
			"vm-6",
			"vm-5",
			"vm-4",
			"vm-3",
			"vm-2",
			"vm-1",
		]);
		expect(d.markBuildReleased).not.toHaveBeenCalled();
		expect(result.deletedLeastRecentlyUsed).toBe(8);
	});

	it("queues a capture for a candidate without a current checkpoint instead of deleting it", async () => {
		const captureCheckpoints = vi.fn(async () => undefined);
		const d = deps({
			listVms: vi.fn(async () => nearFull()),
			idleChatMachines: vi.fn(async () => []),
			evictionCandidates: vi.fn(async () => [
				{
					vmId: "vm-8",
					checkpointed: false as const,
					sessionsToCapture: [{ user_id: "u1", id: "s8" }],
				},
			]),
			captureCheckpoints,
		});
		const result = await sweepStorage(d);
		expect(d.destroyVm).not.toHaveBeenCalled();
		expect(captureCheckpoints).toHaveBeenCalledWith([
			{ user_id: "u1", id: "s8" },
		]);
		expect(result.checkpointsRequested).toBe(1);
	});

	it("does not look for candidates when storage and the saved count are fine", async () => {
		const evictionCandidates = vi.fn(async () => []);
		await sweepStorage(deps({ evictionCandidates }));
		expect(evictionCandidates).not.toHaveBeenCalled();
	});

	it("measures after the earlier steps, so machines they deleted count as freed", async () => {
		// 89 machines; the idle sweep deletes one old one, leaving 88: still far over 70%.
		const vms = [...nearFull(), vm("vm-idle", "paused", 30)];
		const d = deps({
			listVms: vi.fn(async () => vms),
			idleChatMachines: vi.fn(async () => ["vm-idle"]),
			evictionCandidates: vi.fn(async () =>
				[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
					vmId: `vm-${n}`,
					checkpointed: true as const,
				})),
			),
		});
		const result = await sweepStorage(d);
		expect(result.deletedIdle).toBe(1);
		expect(result.deletedLeastRecentlyUsed).toBe(8);
	});

	it("a failing candidate query, delete or capture never stops the other steps or fails the job", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const d = deps({
			listVms: vi.fn(async () => nearFull()),
			idleChatMachines: vi.fn(async () => []),
			staleBuildMachines: vi.fn(async () => ["vm-f0"]),
			evictionCandidates: vi.fn(async () => {
				throw new Error("db down");
			}),
		});
		const result = await sweepStorage(d);
		expect(result.deletedBuilds).toBe(1);
		expect(d.alert).toHaveBeenCalled();

		const failingCapture = deps({
			listVms: vi.fn(async () => nearFull()),
			idleChatMachines: vi.fn(async () => []),
			destroyVm: vi.fn(async (id: string) => {
				if (id === "vm-7") throw new Error("provider down");
			}),
			evictionCandidates: vi.fn(async () => [
				{
					vmId: "vm-8",
					checkpointed: false as const,
					sessionsToCapture: [{ user_id: "u1", id: "s8" }],
				},
				...[1, 2, 3, 4, 5, 6, 7].map((n) => ({
					vmId: `vm-${n}`,
					checkpointed: true as const,
				})),
			]),
			captureCheckpoints: vi.fn(async () => {
				throw new Error("lease table down");
			}),
		});
		const second = await sweepStorage(failingCapture);
		// vm-7's delete failed: retried next run, the rest still went.
		expect(second.deletedLeastRecentlyUsed).toBe(6);
		expect(second.checkpointsRequested).toBe(0);
		expect(failingCapture.alert).toHaveBeenCalled();
		warn.mockRestore();
	});
});

describe("delete-only eviction (the minute pass)", () => {
	const many = (n: number) =>
		Array.from({ length: n }, (_, i) => vm(`vm-${i}`, "paused", i + 1));

	it("deletes checkpointed candidates, never captures, never touches an uncheckpointed or running machine", async () => {
		const captureCheckpoints = vi.fn(async () => undefined);
		const vms = [...many(69), vm("vm-run", "running", 900)];
		const destroyVm = vi.fn(async (_id: string) => undefined);
		const d = deps({
			destroyVm,
			listVms: vi.fn(async () => vms),
			evictionCandidates: vi.fn(async () => [
				{ vmId: "vm-run", checkpointed: true as const },
				{
					vmId: "vm-68",
					checkpointed: false as const,
					sessionsToCapture: [{ user_id: "u1", id: "s68" }],
				},
				{ vmId: "vm-67", checkpointed: true as const },
				{ vmId: "vm-66", checkpointed: true as const },
			]),
			captureCheckpoints,
		});
		const result = await sweepEvictionDeleteOnly(d);
		expect(destroyVm.mock.calls.map(([id]) => id)).toEqual(["vm-67", "vm-66"]);
		expect(captureCheckpoints).not.toHaveBeenCalled();
		expect(result.deleted).toBe(2);
	});

	it("asks the database nothing while storage and the saved count are fine", async () => {
		const evictionCandidates = vi.fn(async () => []);
		const result = await sweepEvictionDeleteOnly(
			deps({ evictionCandidates, listVms: vi.fn(async () => many(10)) }),
		);
		expect(evictionCandidates).not.toHaveBeenCalled();
		expect(result.deleted).toBe(0);
	});

	it("deletes at most 40 in one pass, and a failure never throws", async () => {
		const vms = many(200);
		const d = deps({
			listVms: vi.fn(async () => vms),
			evictionCandidates: vi.fn(async () =>
				vms.map((v) => ({ vmId: v.id, checkpointed: true as const })),
			),
		});
		expect((await sweepEvictionDeleteOnly(d)).deleted).toBe(40);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await expect(
			sweepEvictionDeleteOnly(
				deps({
					listVms: vi.fn(async () => {
						throw new Error("provider down");
					}),
				}),
			),
		).resolves.toEqual({ deleted: 0 });
		warn.mockRestore();
	});
});
