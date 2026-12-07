// The agent's admission, reaper and trim on the Firecracker backend (fake host): what the 100-user test OOM taught.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFirecrackerBackend } from "./firecracker.mjs";
import { backendOptions, createWorld } from "./firecracker-world.mjs";
import { createWorkspaces } from "./workspaces.mjs";

const spec = (id) => ({ id, cpu: 2, memoryMiB: 4096, diskMiB: 16384 });
const meminfo = (availableMiB, totalMiB = 63_256) => `MemTotal: ${totalMiB * 1024} kB\nMemAvailable: ${availableMiB * 1024} kB\n`;

function host({ available = 62_000 } = {}) {
	const state = { available, clock: 1_000_000 };
	const world = createWorld();
	const backend = createFirecrackerBackend(backendOptions(world, { readMeminfo: () => meminfo(state.available), now: () => state.clock }));
	const workspaces = createWorkspaces({ backend, diskFreeMiB: () => 900_000, now: () => state.clock });
	const balloon = () => [...world.vms.values()].map((vm) => vm.balloon);
	const trims = () => world.log.filter((entry) => entry[0] === "guest" && entry[1] === "trim").length;
	return { state, world, backend, workspaces, balloon, trims };
}

describe("free slots by reservation", () => {
	it("a 64 GiB host reports 64 slots (900 MiB each), and each machine takes one", async () => {
		const { workspaces } = host();
		const empty = await workspaces.health();
		assert.equal(empty.freeSlots, 64);
		assert.equal(empty.capacity, 64);
		for (const id of ["ws-aaaaaaaa01", "ws-aaaaaaaa02", "ws-aaaaaaaa03"]) await workspaces.create(spec(id));
		const three = await workspaces.health();
		assert.equal(three.workspaces, 3);
		assert.equal(three.freeSlots, 61);
		assert.equal(three.capacity, 64, "capacity does not drift as machines are admitted");
	});

	it("refuses new machines and reports no free slots while the host's real memory is under 10 GiB", async () => {
		const { workspaces, state } = host();
		await workspaces.create(spec("ws-aaaaaaaa01"));
		state.available = 9_500;
		assert.equal((await workspaces.health()).freeSlots, 0);
		await assert.rejects(workspaces.create(spec("ws-aaaaaaaa02")), (error) => error.status === 503 && /host full/.test(error.message));
		state.available = 30_000;
		assert.ok((await workspaces.health()).freeSlots > 0, "admits again once memory is back");
	});
});

describe("a bare-metal host (384 GiB)", () => {
	it("reports about 390 slots: the resident cap and the disk assumption built for 75-slot hosts do not clip it", async () => {
		const state = { available: 380_000, clock: 1_000_000 };
		const world = createWorld();
		const backend = createFirecrackerBackend(backendOptions(world, { readMeminfo: () => meminfo(state.available, 386_000), now: () => state.clock }));
		// 1.25 TiB data volume, as the launch template gives it: the disk term of admission must not be the limit.
		const workspaces = createWorkspaces({ backend, diskFreeMiB: () => 1_250 * 1024, now: () => state.clock });
		const health = await workspaces.health();
		assert.ok(health.capacity >= 385 && health.capacity <= 400, `capacity ${health.capacity}`);
		assert.equal(health.freeSlots, health.capacity);
	});

	it("refuses below max(10 GiB, 6% of RAM) of real free memory, not at the 64 GiB host's 10 GiB", async () => {
		const state = { available: 380_000, clock: 1_000_000 };
		const world = createWorld();
		const backend = createFirecrackerBackend(backendOptions(world, { readMeminfo: () => meminfo(state.available, 386_000), now: () => state.clock }));
		const workspaces = createWorkspaces({ backend, diskFreeMiB: () => 1_250 * 1024, now: () => state.clock });
		state.available = 30_000;
		assert.ok((await workspaces.health()).freeSlots > 0, "30 GiB free is fine on a 384 GiB host");
		state.available = 20_000;
		assert.equal((await workspaces.health()).freeSlots, 0, "under 6% of RAM nothing is admitted");
	});
});

describe("the reaper and the same pressure signal", () => {
	it("stops machines idle 60 s once real memory drops under 12 GiB, and not before", async () => {
		const { workspaces, state } = host();
		await workspaces.create(spec("ws-aaaaaaaa01"));
		state.clock += 61_000;
		assert.deepEqual((await workspaces.reapIdle()).stopped, [], "plenty of memory: idle 61 s is fine");
		state.available = 11_500;
		assert.deepEqual((await workspaces.reapIdle()).stopped, ["ws-aaaaaaaa01"]);
	});

	it("a machine in use is not stopped under pressure", async () => {
		const { workspaces, state } = host({ available: 11_000 });
		await workspaces.create(spec("ws-aaaaaaaa01"));
		state.clock += 30_000;
		await workspaces.exec("ws-aaaaaaaa01", { command: "true", cwd: "/workspace", timeoutMs: 5000, env: {} });
		state.clock += 30_000;
		assert.deepEqual((await workspaces.reapIdle()).stopped, []);
	});
});

describe("trim of idle machines", () => {
	it("an idle machine is trimmed after a minute, once, and its balloon takes the free memory", async () => {
		const { workspaces, state, balloon, trims } = host();
		await workspaces.create(spec("ws-aaaaaaaa01"));
		state.clock += 30_000;
		await workspaces.reapIdle();
		assert.equal(trims(), 0, "not idle long enough");
		state.clock += 31_000;
		await workspaces.reapIdle();
		assert.equal(trims(), 1);
		assert.deepEqual(balloon(), [2744]);
		state.clock += 30_000;
		await workspaces.reapIdle();
		assert.equal(trims(), 1, "not trimmed again until it is used");
	});

	it("the next call deflates the balloon first, and the machine can be trimmed again after it goes idle", async () => {
		const { workspaces, state, balloon, trims } = host();
		await workspaces.create(spec("ws-aaaaaaaa01"));
		state.clock += 61_000;
		await workspaces.reapIdle();
		assert.deepEqual(balloon(), [2744]);
		await workspaces.exec("ws-aaaaaaaa01", { command: "true", cwd: "/workspace", timeoutMs: 5000, env: {} });
		assert.deepEqual(balloon(), [0]);
		state.clock += 61_000;
		await workspaces.reapIdle();
		assert.equal(trims(), 2);
		assert.deepEqual(balloon(), [2744]);
	});

	it("a machine that is working (CPU) is not trimmed", async () => {
		const { workspaces, state, world, trims } = host();
		await workspaces.create(spec("ws-aaaaaaaa01"));
		const pid = [...world.vms.values()][0].pid;
		world.procStat.set(pid, { utime: 0, stime: 0, starttime: 0 });
		state.clock += 61_000;
		world.procStat.set(pid, { utime: 500_000, stime: 0, starttime: 0 });
		await workspaces.reapIdle();
		assert.equal(trims(), 0);
	});
});
