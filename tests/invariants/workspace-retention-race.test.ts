import { describe, expect, it, vi } from "vitest";
import { sweepStorage } from "#/server/adapters/freestyle/storage-retention";

/**
 * VM-05 (docs/invariants/workspace-ownership.md): storage retention never
 * deletes a machine that is running or whose chat has a turn. The real
 * sweepStorage, with a fake provider and database whose state the person
 * changes between the sweep's reads and its delete. Nothing here reaches
 * Freestyle.
 */
const DAY = 86_400_000;
const now = new Date("2026-11-28T12:00:00Z");

/** A provider and a chat table that the sweep and the person both act on. */
function world() {
	const provider = new Map([
		[
			"vm-a",
			{
				id: "vm-a",
				state: "paused",
				resources: { storage: 32768 },
				lastNetworkActivity: new Date(now.getTime() - 8 * DAY).toISOString(),
			},
		],
		[
			"vm-b",
			{
				id: "vm-b",
				state: "paused",
				resources: { storage: 32768 },
				lastNetworkActivity: new Date(now.getTime() - 9 * DAY).toISOString(),
			},
		],
	]);
	const turnRunningOn = new Set<string>();
	const deletedWhileInUse: string[] = [];
	/** The person sends a message in the chat on this VM: a turn is queued and the VM resumes. */
	const wake = (id: string) => {
		turnRunningOn.add(id);
		const vm = provider.get(id);
		if (vm) {
			vm.state = "running";
			vm.lastNetworkActivity = now.toISOString();
		}
	};
	return { provider, turnRunningOn, deletedWhileInUse, wake };
}

function sweepDeps(
	w: ReturnType<typeof world>,
	hooks: { afterIdleRead?: () => void; afterDelete?: (id: string) => void },
) {
	return {
		now,
		quotaGiB: 3125,
		// One provider listing, taken first, as runStorageRetention does.
		listVms: vi.fn(async () =>
			[...w.provider.values()].map((vm) => ({ ...vm })),
		),
		snapshotCount: vi.fn(async () => 0),
		// idleChatMachineIds' predicate, read once (no running or queued turn).
		idleChatMachines: vi.fn(async () => {
			const idle = [...w.provider.keys()].filter(
				(id) => !w.turnRunningOn.has(id),
			);
			hooks.afterIdleRead?.();
			return idle;
		}),
		staleBuildMachines: vi.fn(async () => [] as string[]),
		destroyVm: vi.fn(async (id: string) => {
			if (w.turnRunningOn.has(id) || w.provider.get(id)?.state === "running")
				w.deletedWhileInUse.push(id);
			w.provider.delete(id);
			hooks.afterDelete?.(id);
		}),
		markBuildReleased: vi.fn(async () => undefined),
		alert: vi.fn(async () => undefined),
	};
}

describe("VM-05: retention never deletes a machine in use", () => {
	it("control: a chat woken before the sweep starts keeps its machine", async () => {
		const w = world();
		w.wake("vm-a");
		await sweepStorage(sweepDeps(w, {}));
		expect(w.provider.has("vm-a")).toBe(true);
		expect(w.deletedWhileInUse).toEqual([]);
	});

	it("counterexample: a chat woken after the idle read loses its running machine", async () => {
		const w = world();
		// list VMs (paused) -> idle read (no turn) -> the person sends -> delete.
		await sweepStorage(sweepDeps(w, { afterIdleRead: () => w.wake("vm-a") }));
		expect(w.deletedWhileInUse).toEqual(["vm-a"]);
	});

	it("counterexample: the sequential deletes widen the window to the whole run", async () => {
		const w = world();
		// While the sweep deletes vm-a, the person opens the chat on vm-b.
		await sweepStorage(
			sweepDeps(w, { afterDelete: (id) => id === "vm-a" && w.wake("vm-b") }),
		);
		expect(w.deletedWhileInUse).toEqual(["vm-b"]);
	});
});
