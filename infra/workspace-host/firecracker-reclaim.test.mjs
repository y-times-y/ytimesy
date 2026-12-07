// A spot reclaim on a Firecracker host, end to end against the fake host (firecracker-world.mjs): the agent drains,
// boots the machines the idle reaper had stopped, pushes every workspace's work-in-progress through the guest, and exits.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFirecrackerBackend } from "./firecracker.mjs";
import { backendOptions, createWorld } from "./firecracker-world.mjs";
import { createDrain } from "./server.mjs";
import { CHECKPOINT_SCRIPT } from "./workspace-common.mjs";
import { createWorkspaces } from "./workspaces.mjs";

const target = (id) => ({ remote: "https://github.com/o/r.git", ref: `refs/ytimesy/wip/${id}`, message: "save" });
const ids = ["ws-aaaaaaaa01", "ws-aaaaaaaa02", "ws-aaaaaaaa03", "ws-aaaaaaaa04"];

async function hostWith(list) {
	const world = createWorld();
	world.guestExec = () => ({ stdout: Buffer.from(`commit ${"a".repeat(40)}\npushed\n`) });
	const backend = createFirecrackerBackend(backendOptions(world));
	const workspaces = createWorkspaces({ backend, capacity: 50, memoryAvailableMiB: () => 200_000 });
	for (const id of list) {
		await workspaces.create({ id, cpu: 2, memoryMiB: 4096, diskMiB: 16384 });
		await workspaces.checkpoint(id, target(id));
	}
	return { world, backend, workspaces };
}

describe("a spot reclaim on a Firecracker host", () => {
	it("saves every workspace through its guest, the stopped ones too, then exits", async () => {
		const { world, backend, workspaces } = await hostWith(ids);
		// The idle reaper stopped two of them (their disks stay; the next call cold-boots them).
		await backend.stop(ids[2]);
		await backend.stop(ids[3]);
		assert.equal((await backend.inspect(ids[2])).running, false);
		const before = world.log.filter((entry) => entry[0] === "guest" && entry[1] === "exec").length;

		const exits = [];
		const heartbeats = [];
		const drain = createDrain({
			server: { close() {} },
			workspaces,
			beat: async () => heartbeats.push((await workspaces.health()).draining ?? false),
			exit: (code) => exits.push(code),
			log: { log() {}, warn() {} },
		});
		await drain.terminate("spot interruption", '{"action":"terminate","time":"2026-12-07T04:02:00Z"}');

		const pushes = world.log.filter((entry) => entry[0] === "guest" && entry[1] === "exec").slice(before).filter(([, , request]) => request.argv?.includes(CHECKPOINT_SCRIPT));
		assert.equal(pushes.length, ids.length, "one push per workspace, none left behind");
		assert.deepEqual(new Set(pushes.map(([, , request]) => request.argv.at(-2))), new Set(ids.map((id) => target(id).ref)));
		assert.deepEqual(heartbeats, [true], "the edge was told before anything was closed");
		assert.deepEqual(exits, [0]);
		assert.equal((await backend.inspect(ids[2])).running, true, "a stopped machine was booted to be saved");
	});

	it("a rebalance recommendation drains early without stopping or exiting anything", async () => {
		const { backend, workspaces } = await hostWith(ids.slice(0, 2));
		const exits = [];
		const drain = createDrain({ server: { close() { throw new Error("must stay open"); } }, workspaces, beat: async () => {}, exit: (code) => exits.push(code), log: { log() {}, warn() {} } });
		await drain.rebalance("{}");
		const health = await workspaces.health();
		assert.deepEqual([health.draining, health.freeSlots], [true, 0]);
		assert.deepEqual(exits, []);
		assert.equal((await backend.inspect(ids[0])).running, true);
		await assert.rejects(workspaces.create({ id: "ws-bbbbbbbb01", cpu: 2, memoryMiB: 4096, diskMiB: 16384 }), /host draining/);
	});
});
