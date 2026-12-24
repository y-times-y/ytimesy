import { describe, expect, it, vi } from "vitest";
import {
	ORPHAN_DELETE_CAP,
	ORPHAN_ELSEWHERE_MIN_AGE_MS,
	ORPHAN_MIN_AGE_MS,
	orphanVmSweepEnabled,
	sweepOrphanVms,
} from "./orphan-vm-sweep";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const ON = { YTIMESY_ORPHAN_VM_SWEEP: "on" } as NodeJS.ProcessEnv;
const old = new Date(NOW - ORPHAN_MIN_AGE_MS - 60_000).toISOString();
const young = new Date(NOW - ORPHAN_MIN_AGE_MS + 60_000).toISOString();
const chat = (id: string, createdAt = old, purpose = "ytimesy-workspace") => ({
	id,
	slug: `slug-${id}`,
	createdAt,
	metadata: { purpose },
});

function fleet(vms: ReturnType<typeof chat>[]) {
	const remove = vi.fn(async () => undefined);
	const ref = vi.fn(() => ({ delete: remove }));
	const list = vi.fn(async ({ offset }: { offset: number }) => ({
		vms: vms.slice(offset, offset + 100),
		totalCount: vms.length,
	}));
	return { remove, ref, client: { vms: { list, ref } } as never };
}

vi.mock("./delete-vm", async (original) => ({
	...(await original<typeof import("./delete-vm")>()),
	deleteUnusedVm: async (
		client: { vms: { ref(id: string): { delete(): Promise<void> } } },
		id: string,
	) => client.vms.ref(id).delete(),
}));

describe("orphan machine sweep", () => {
	it("is on unless YTIMESY_ORPHAN_VM_SWEEP is off, and then touches nothing", async () => {
		const OFF = { YTIMESY_ORPHAN_VM_SWEEP: "off" } as NodeJS.ProcessEnv;
		expect(orphanVmSweepEnabled({} as NodeJS.ProcessEnv)).toBe(true);
		expect(orphanVmSweepEnabled(OFF)).toBe(false);
		expect(orphanVmSweepEnabled(ON)).toBe(true);
		const { client, remove } = fleet([chat("vm-1")]);
		const hasOwner = vi.fn(async () => false);
		const counts = await sweepOrphanVms(client, {
			now: NOW,
			hasOwner,
			env: OFF,
		});
		expect(counts.deleted).toBe(0);
		expect(hasOwner).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
	});

	it("deletes an old unowned chat machine", async () => {
		const { client, ref } = fleet([chat("vm-1")]);
		const counts = await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => false,
			env: ON,
		});
		expect(counts.deleted).toBe(1);
		expect(ref).toHaveBeenCalledWith("vm-1");
	});

	it("keeps a machine a row refers to (chat, workspace, admission hold, build)", async () => {
		const { client, remove } = fleet([chat("vm-owned")]);
		const counts = await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => true,
			env: ON,
		});
		expect(remove).not.toHaveBeenCalled();
		expect(counts.skipped).toBe(1);
	});

	it("keeps a machine younger than 20 minutes", async () => {
		const { client, remove } = fleet([chat("vm-new", young)]);
		await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => false,
			elsewhere: async () => false,
			env: ON,
		});
		expect(remove).not.toHaveBeenCalled();
	});

	it("keeps machines that are not product chat machines (proof, retention check, no tag)", async () => {
		const { client, remove } = fleet([
			chat("vm-proof", old, "ytimesy-proof"),
			chat("vm-check", old, "ytimesy-retention-verification"),
			{ id: "vm-bare", slug: "x", createdAt: old, metadata: { purpose: "" } },
		]);
		await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => false,
			env: ON,
		});
		expect(remove).not.toHaveBeenCalled();
	});

	it("checks the database again right before each delete", async () => {
		const { client, remove } = fleet([chat("vm-a"), chat("vm-b")]);
		const order: string[] = [];
		remove.mockImplementation(async () => void order.push("delete"));
		const hasOwner = vi.fn(async (vm: { id: string }) => {
			order.push(`check-${vm.id}`);
			// vm-b gains an owner while vm-a is being deleted.
			return vm.id === "vm-b";
		});
		await sweepOrphanVms(client, { now: NOW, hasOwner, env: ON });
		expect(order).toEqual(["check-vm-a", "delete", "check-vm-b"]);
	});

	it("deletes at most the cap per pass", async () => {
		const many = Array.from({ length: ORPHAN_DELETE_CAP + 7 }, (_, i) =>
			chat(`vm-${i}`),
		);
		const { client, remove } = fleet(many);
		const counts = await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => false,
			env: ON,
		});
		expect(remove).toHaveBeenCalledTimes(ORPHAN_DELETE_CAP);
		expect(counts.deleted).toBe(ORPHAN_DELETE_CAP);
	});

	it("keeps a machine when the ownership check fails", async () => {
		const { client, remove } = fleet([chat("vm-1")]);
		await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => {
				throw new Error("database down");
			},
			env: ON,
		});
		expect(remove).not.toHaveBeenCalled();
	});

	it("deletes at most 40 per pass", async () => {
		expect(ORPHAN_DELETE_CAP).toBe(40);
		const many = Array.from({ length: 55 }, (_, i) => chat(`vm-${i}`));
		const { client, remove } = fleet(many);
		const counts = await sweepOrphanVms(client, {
			now: NOW,
			hasOwner: async () => false,
			env: ON,
		});
		expect(remove).toHaveBeenCalledTimes(40);
		expect(counts.deleted).toBe(40);
	});

	describe("a copy whose chat went to another provider", () => {
		const ageMs = ORPHAN_ELSEWHERE_MIN_AGE_MS + 60_000;
		const mid = new Date(NOW - ageMs).toISOString();

		it("is 8 minutes, shorter than the 20 of every other kind", () => {
			expect(ORPHAN_ELSEWHERE_MIN_AGE_MS).toBe(8 * 60_000);
			expect(ORPHAN_MIN_AGE_MS).toBe(20 * 60_000);
		});

		it("is deleted at 8 minutes when its chat shows another provider and no row names it", async () => {
			const { client, ref } = fleet([chat("vm-ec2", mid)]);
			const hasOwner = vi.fn(async () => true);
			const counts = await sweepOrphanVms(client, {
				now: NOW,
				hasOwner,
				elsewhere: async () => true,
				namedByRow: async () => false,
				env: ON,
			});
			expect(counts.deleted).toBe(1);
			expect(ref).toHaveBeenCalledWith("vm-ec2");
		});

		it("is kept at 8 minutes when its chat is still on Freestyle, is gone, or the check is unsure", async () => {
			const { client, remove } = fleet([chat("vm-fs", mid)]);
			await sweepOrphanVms(client, {
				now: NOW,
				hasOwner: async () => false,
				elsewhere: async () => false,
				namedByRow: async () => false,
				env: ON,
			});
			await sweepOrphanVms(client, {
				now: NOW,
				hasOwner: async () => false,
				elsewhere: async () => {
					throw new Error("database down");
				},
				namedByRow: async () => false,
				env: ON,
			});
			expect(remove).not.toHaveBeenCalled();
		});

		it("is kept when a row names the machine", async () => {
			const { client, remove } = fleet([chat("vm-named", mid)]);
			await sweepOrphanVms(client, {
				now: NOW,
				hasOwner: async () => false,
				elsewhere: async () => true,
				namedByRow: async () => true,
				env: ON,
			});
			expect(remove).not.toHaveBeenCalled();
		});

		it("is kept under 8 minutes even when elsewhere", async () => {
			const fresh = new Date(
				NOW - ORPHAN_ELSEWHERE_MIN_AGE_MS + 60_000,
			).toISOString();
			const { client, remove } = fleet([chat("vm-fresh", fresh)]);
			const elsewhere = vi.fn(async () => true);
			await sweepOrphanVms(client, {
				now: NOW,
				hasOwner: async () => false,
				elsewhere,
				namedByRow: async () => false,
				env: ON,
			});
			expect(remove).not.toHaveBeenCalled();
			expect(elsewhere).not.toHaveBeenCalled();
		});

		it("keeps the 20 minute rule and its ownership check for an old machine", async () => {
			const { client, remove } = fleet([chat("vm-old")]);
			const elsewhere = vi.fn(async () => true);
			await sweepOrphanVms(client, {
				now: NOW,
				hasOwner: async () => true,
				elsewhere,
				namedByRow: async () => false,
				env: ON,
			});
			expect(remove).not.toHaveBeenCalled();
		});
	});
});
