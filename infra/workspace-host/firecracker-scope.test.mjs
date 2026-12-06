// VM process isolation: each VMM runs in its own transient systemd scope under ytimesy-vms.slice, so the agent's
// restart, stop or OOM kill never takes the machines with it (2026-12-06 load test: one memory spike killed the agent
// service and, through its cgroup, every Firecracker process on the host).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFirecrackerBackend, createFirecrackerBackendFromEnv } from "./firecracker.mjs";
import { SCOPE_OVERHEAD_MIB, vmMemoryMaxMiB, vmScopeUnit } from "./firecracker-scope.mjs";
import { backendOptions, createWorld } from "./firecracker-world.mjs";
import { BASE_IMAGE_TAG } from "./workspace-common.mjs";

const ID = "ws-aaaaaaaa01";
const ID2 = "ws-aaaaaaaa02";
const spec = (id = ID, extra = {}) => ({ id, cpu: 2, memoryMiB: 4096, diskMiB: 16384, image: BASE_IMAGE_TAG, ...extra });
const SCOPE = { slice: "ytimesy-vms.slice" };

function setup(extra = {}) {
	const world = createWorld();
	const backend = createFirecrackerBackend(backendOptions(world, { scope: SCOPE, ...extra }));
	const spawns = () => world.log.filter((entry) => entry[0] === "spawn");
	const runs = (name) => world.log.filter((entry) => entry[0] === "run" && entry[1] === name).map((entry) => entry.slice(2));
	return { world, backend, spawns, runs };
}

describe("the scope a VMM runs in", () => {
	it("names the unit after the machine and gives the VMM the guest's memory plus a fixed overhead, no swap, and no OOM policy that stops siblings", () => {
		assert.equal(vmScopeUnit(ID), `ytimesy-vm-${ID}.scope`);
		assert.equal(vmMemoryMaxMiB(4096), 4096 + SCOPE_OVERHEAD_MIB);
		assert.ok(vmMemoryMaxMiB(65536) > 65536 + SCOPE_OVERHEAD_MIB - 1, "large machines get proportional headroom");
	});

	it("starts the VMM through systemd-run --scope in the VM slice, with the original command after --", async () => {
		const { backend, spawns } = setup();
		await backend.create(spec());
		const [spawn] = spawns();
		const [, command, ...args] = spawn;
		assert.equal(command, "systemd-run");
		const separator = args.indexOf("--");
		assert.ok(separator > 0, "the VMM command follows --");
		const properties = args.slice(0, separator);
		for (const flag of ["--scope", "--quiet", "--collect", "--slice=ytimesy-vms.slice", `--unit=ytimesy-vm-${ID}`]) assert.ok(properties.includes(flag), flag);
		const props = properties.flatMap((value, index) => (properties[index - 1] === "-p" ? [value] : []));
		assert.deepEqual(props.sort(), ["MemorySwapMax=0", `MemoryMax=${vmMemoryMaxMiB(4096)}M`, "OOMPolicy=continue", "TimeoutStopSec=5s"].sort());
		assert.equal(args[separator + 1], "/usr/local/bin/firecracker");
		assert.ok(args.includes("--api-sock") && args.includes("--config-file"), "the VMM's own arguments are unchanged");
	});

	it("uses each machine's own size for the cap", async () => {
		const { backend, spawns } = setup();
		await backend.create(spec(ID, { memoryMiB: 4096 }));
		await backend.create(spec(ID2, { memoryMiB: 16384 }));
		const caps = spawns().map((spawn) => spawn.find((arg) => /^MemoryMax=/.test(arg)));
		assert.deepEqual(caps, [`MemoryMax=${vmMemoryMaxMiB(4096)}M`, `MemoryMax=${vmMemoryMaxMiB(16384)}M`]);
	});

	it("wraps the jailer the same way", async () => {
		const { backend, spawns } = setup({ jailer: { bin: "/usr/local/bin/jailer", uid: 10001, gid: 10001, chrootBase: "/fc/j" } });
		await backend.create(spec());
		const [, command, ...args] = spawns()[0];
		assert.equal(command, "systemd-run");
		assert.equal(args[args.indexOf("--") + 1], "/usr/local/bin/jailer");
	});

	it("does not wrap anything when no scope is configured (the default, and a host without systemd)", async () => {
		const world = createWorld();
		const backend = createFirecrackerBackend(backendOptions(world));
		await backend.create(spec());
		assert.equal(world.log.find((entry) => entry[0] === "spawn")[1], "/usr/local/bin/firecracker");
	});
});

describe("stopping and removing", () => {
	it("a VM that ignores the shutdown is killed through its scope, then by pid as a fallback", async () => {
		const { world, backend, runs } = setup();
		await backend.create(spec());
		world.shutdownLeavesVmRunning = true;
		await backend.stop(ID);
		assert.deepEqual(runs("systemctl"), [["kill", "--kill-whom=all", "--signal=SIGKILL", `ytimesy-vm-${ID}.scope`]]);
		assert.equal(world.log.some((entry) => entry[0] === "kill"), true, "the pid is killed too, in case systemctl could not");
		assert.equal((await backend.inspect(ID)).running, false);
	});

	it("a VM that shuts down by itself needs no kill at all", async () => {
		const { world, backend, runs } = setup();
		await backend.create(spec());
		await backend.stop(ID);
		assert.deepEqual(runs("systemctl"), []);
		assert.equal(world.log.some((entry) => entry[0] === "kill"), false);
	});

	it("removing a running machine kills its scope", async () => {
		const { backend, runs } = setup();
		await backend.create(spec());
		await backend.remove(ID);
		assert.deepEqual(runs("systemctl"), [["kill", "--kill-whom=all", "--signal=SIGKILL", `ytimesy-vm-${ID}.scope`]]);
	});

	it("a failing systemctl never fails the stop (the pid kill is the fallback)", async () => {
		const { world, backend } = setup();
		world.failCommand = (command) => (command === "systemctl" ? { stdout: Buffer.alloc(0), stderr: Buffer.from("Unit not found"), exitCode: 5 } : undefined);
		await backend.create(spec());
		world.shutdownLeavesVmRunning = true;
		await backend.stop(ID);
		assert.equal((await backend.inspect(ID)).running, false);
	});
});

describe("the agent restarts", () => {
	it("adopts the VMs that kept running, touching none of them: no spawn, no kill, no systemctl", async () => {
		const first = setup();
		await first.backend.create(spec(ID));
		await first.backend.create(spec(ID2));
		const before = first.world.log.length;
		// A new agent over the same disk and the same still-running VMs.
		const second = createFirecrackerBackend(backendOptions(first.world, { scope: SCOPE }));
		assert.deepEqual((await second.listIds()).sort(), [ID, ID2]);
		assert.deepEqual((await second.residentIds()).sort(), [ID, ID2]);
		await second.start(ID);
		const exec = await second.exec(ID, { command: "true", cwd: "/workspace", timeoutMs: 5000, env: {} }).catch((error) => error);
		const after = first.world.log.slice(before);
		assert.equal(after.some((entry) => entry[0] === "spawn" || entry[0] === "kill"), false, "nothing was started or killed");
		assert.equal(after.some((entry) => entry[0] === "run" && entry[1] === "systemctl"), false);
		assert.ok(exec, "the adopted machine answers over its own vsock path");
	});
});

describe("one VM runs out of memory", () => {
	it("only that VM dies: the others keep answering and a new one can be made", async () => {
		const { world, backend } = setup();
		await backend.create(spec(ID));
		await backend.create(spec(ID2));
		const [victim] = world.vms.values();
		victim.alive = false; // the kernel OOM-killed this scope's VMM; OOMPolicy=continue leaves everything else alone
		assert.equal((await backend.inspect(ID)).running, false);
		assert.equal((await backend.inspect(ID2)).running, true);
		assert.ok(await backend.exec(ID2, { command: "true", cwd: "/workspace", timeoutMs: 5000, env: {} }));
		await backend.create(spec("ws-aaaaaaaa03"));
		assert.equal((await backend.inspect("ws-aaaaaaaa03")).running, true);
		assert.deepEqual((await backend.residentIds()).sort(), [ID2, "ws-aaaaaaaa03"]);
	});

	it("the dead VM can be started again from its disk, in a fresh scope", async () => {
		const { world, backend, spawns } = setup();
		await backend.create(spec(ID));
		[...world.vms.values()][0].alive = false;
		await backend.start(ID);
		assert.equal((await backend.inspect(ID)).running, true);
		assert.equal(spawns().length, 2);
		assert.equal(spawns()[1][1], "systemd-run");
	});
});

describe("configuration from the environment", () => {
	it("WORKSPACE_HOST_FC_SCOPE=on wraps, off does not, and unset follows whether systemd is the init system", async () => {
		const build = (env, hasSystemd) => {
			const world = createWorld();
			const backend = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_DIR: "/fc", ...env }, { ...backendOptions(world), hasSystemd: () => hasSystemd });
			return { world, backend };
		};
		for (const [env, systemd, wrapped] of [[{ WORKSPACE_HOST_FC_SCOPE: "on" }, false, true], [{ WORKSPACE_HOST_FC_SCOPE: "off" }, true, false], [{}, true, true], [{}, false, false]]) {
			const { world, backend } = build(env, systemd);
			await backend.create(spec());
			assert.equal(world.log.find((entry) => entry[0] === "spawn")[1] === "systemd-run", wrapped, JSON.stringify([env, systemd]));
		}
	});

	it("rejects an unknown value", () => {
		assert.throws(() => createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_SCOPE: "maybe" }, { hasSystemd: () => true }), /WORKSPACE_HOST_FC_SCOPE/);
	});
});
