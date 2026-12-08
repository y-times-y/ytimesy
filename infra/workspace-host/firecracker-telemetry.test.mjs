// Memory telemetry for a Firecracker host: the `fc-memory` line every 30 s and the `fc-vm-exit` line, against the fake host.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFirecrackerBackend } from "./firecracker.mjs";
import { backendOptions, createWorld } from "./firecracker-world.mjs";
import { TELEMETRY_DEFAULT_S, cgroupMiB, oomKillCount, percentile, pressureName, shortHash, startMemoryTelemetry, telemetryIntervalS } from "./firecracker-telemetry.mjs";
import { createWorkspaces } from "./workspaces.mjs";
import { BASE_IMAGE_TAG } from "./workspace-common.mjs";

const ID = "ws-aaaaaaaa01";
const ID2 = "ws-aaaaaaaa02";
const ID3 = "ws-aaaaaaaa03";
const spec = (id = ID, extra = {}) => ({ id, cpu: 2, memoryMiB: 4096, diskMiB: 16384, image: BASE_IMAGE_TAG, ...extra });
const meminfo = (availableMiB, totalMiB = 63_256) => `MemTotal: ${totalMiB * 1024} kB\nMemAvailable: ${availableMiB * 1024} kB\n`;
const SLICE = "/sys/fs/cgroup/ytimesy-vms.slice";
const MiB = 1024 * 1024;

/** A cgroup reader over a plain object of path -> text; a missing path throws like a missing file. */
const cgroups = (files = {}) => (path) => {
	if (path in files) return files[path];
	throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
};

function setup({ files, logs = [], mem = meminfo(50_000), extra } = {}) {
	const world = createWorld();
	const backend = createFirecrackerBackend(
		backendOptions(world, { readMeminfo: () => mem, readCgroup: cgroups(files), log: (entry) => logs.push(entry), scope: false, ...extra }),
	);
	return { world, backend, logs };
}

describe("the fc-memory snapshot", () => {
	it("reports the host, the VMs and the slice in one object with the agreed fields", async () => {
		const files = { [`${SLICE}/memory.current`]: `${40_000 * MiB}\n`, [`${SLICE}/memory.peak`]: `${45_000 * MiB}\n` };
		const { world, backend } = setup({ files, mem: meminfo(20_000) });
		await backend.create(spec(ID));
		await backend.create(spec(ID2));
		await backend.create(spec(ID3));
		const pids = [...world.vms.keys()];
		world.rssMiB.set(pids[0], 400);
		world.rssMiB.set(pids[1], 1000);
		world.rssMiB.set(pids[2], 3000);
		await backend.cpuPercentages();
		const snap = backend.memoryTelemetry();
		assert.deepEqual(Object.keys(snap).sort(), [
			"admissionRefusals", "balloonInflatedMiB", "bootingVms", "execs", "maxVmmRssMiB", "memAvailableMiB", "memTotalMiB", "oomKills",
			"p50VmmRssMiB", "p95VmmRssMiB", "pressure", "reservedMiB", "residentVms", "sliceCurrentMiB", "slicePeakMiB", "sumVmmRssMiB", "trimmedVms", "trims",
		]);
		assert.equal(snap.memAvailableMiB, 20_000);
		assert.equal(snap.memTotalMiB, 63_256);
		assert.equal(snap.residentVms, 3);
		assert.equal(snap.bootingVms, 0);
		assert.equal(snap.sumVmmRssMiB, 4400);
		assert.equal(snap.maxVmmRssMiB, 3000);
		assert.equal(snap.p50VmmRssMiB, 1000);
		assert.equal(snap.p95VmmRssMiB, 3000);
		assert.equal(snap.sliceCurrentMiB, 40_000);
		assert.equal(snap.slicePeakMiB, 45_000);
		// Admission counts each machine at the larger of the reservation (900) and what it holds (1000, 400, 3000).
		assert.equal(snap.reservedMiB, 1000 + 900 + 3000);
		assert.equal(snap.pressure, "normal");
		assert.equal(snap.balloonInflatedMiB, 0);
		assert.equal(snap.trimmedVms, 0);
	});

	it("leaves the slice figures null when the cgroup files are not there (not systemd, not Linux)", async () => {
		const { backend } = setup();
		const snap = backend.memoryTelemetry();
		assert.equal(snap.sliceCurrentMiB, null);
		assert.equal(snap.slicePeakMiB, null);
		assert.equal(snap.residentVms, 0);
		assert.equal(snap.sumVmmRssMiB, 0);
		assert.equal(snap.p95VmmRssMiB, 0);
	});

	it("names the pressure state: normal, shedding (the reaper's mark) and low-watermark (admission refuses)", () => {
		assert.equal(setup({ mem: meminfo(50_000) }).backend.memoryTelemetry().pressure, "normal");
		assert.equal(setup({ mem: meminfo(11_000) }).backend.memoryTelemetry().pressure, "shedding");
		assert.equal(setup({ mem: meminfo(9_000) }).backend.memoryTelemetry().pressure, "low-watermark");
		assert.equal(pressureName("ok"), "normal");
		assert.equal(pressureName("shed"), "shedding");
		assert.equal(pressureName("refuse"), "low-watermark");
	});

	it("counts guest calls, trims and admission refusals since the last line, then starts again from zero", async () => {
		const { backend } = setup();
		await backend.create(spec(ID));
		await backend.exec(ID, { command: "true", cwd: "/workspace", timeoutMs: 1000, env: {} });
		await backend.exec(ID, { command: "true", cwd: "/workspace", timeoutMs: 1000, env: {} });
		const reclaimed = await backend.reclaim(ID);
		assert.equal(reclaimed.reclaimed, true);
		backend.noteAdmissionRefusal();
		backend.noteAdmissionRefusal();
		const first = backend.memoryTelemetry();
		assert.ok(first.execs >= 2, `execs ${first.execs}`);
		assert.equal(first.trims, 1);
		assert.equal(first.admissionRefusals, 2);
		assert.equal(first.trimmedVms, 1);
		assert.ok(first.balloonInflatedMiB > 0);
		const second = backend.memoryTelemetry();
		assert.deepEqual([second.execs, second.trims, second.admissionRefusals], [0, 0, 0]);
		// The balloon is still inflated: that is a level, not a count.
		assert.equal(second.trimmedVms, 1);
		assert.equal(second.balloonInflatedMiB, first.balloonInflatedMiB);
	});

	it("counts an admission refusal when createWorkspaces turns a workspace away for memory", async () => {
		const { backend } = setup({ mem: meminfo(9_000) });
		const workspaces = createWorkspaces({ backend });
		await assert.rejects(() => workspaces.create(spec(ID)), /host full/);
		assert.equal(backend.memoryTelemetry().admissionRefusals, 1);
	});

	it("counts a scope whose cgroup recorded an OOM kill once, then not again until it kills again", async () => {
		const files = {};
		const { backend } = setup({ files, extra: { scope: true } });
		await backend.create(spec(ID));
		await backend.create(spec(ID2));
		assert.equal(backend.memoryTelemetry().oomKills, 0);
		files[`${SLICE}/ytimesy-vm-${ID}.scope/memory.events`] = "low 0\nhigh 0\nmax 3\noom 1\noom_kill 1\n";
		assert.equal(backend.memoryTelemetry().oomKills, 1);
		assert.equal(backend.memoryTelemetry().oomKills, 0);
		files[`${SLICE}/ytimesy-vm-${ID}.scope/memory.events`] = "oom 2\noom_kill 2\n";
		files[`${SLICE}/ytimesy-vm-${ID2}.scope/memory.events`] = "oom 1\noom_kill 1\n";
		assert.equal(backend.memoryTelemetry().oomKills, 2);
	});
});

describe("fc-create and fc-start timing", () => {
	it("logs where a create's time went: disk copy, boot, setup, the total and how many VMs were booting", async () => {
		const { backend, logs } = setup();
		await backend.create(spec(ID));
		const line = logs.find((entry) => entry.message === "fc-create");
		assert.equal(line.level, "info");
		assert.equal(line.id, shortHash(ID));
		for (const field of ["cloneMs", "mkdirMs", "copyMs", "growMs", "metaMs", "bootMs", "setupMs", "totalMs", "booting", "loopLagMs"]) assert.equal(typeof line[field], "number", field);
		assert.ok(!JSON.stringify(line).includes(ID));
	});

	it("logs a cold start's boot time", async () => {
		const { backend, logs } = setup();
		await backend.create(spec(ID));
		await backend.stop(ID);
		await backend.start(ID);
		const line = logs.find((entry) => entry.message === "fc-start");
		assert.equal(line.id, shortHash(ID));
		assert.equal(typeof line.bootMs, "number");
	});
});

describe("fc-vm-exit", () => {
	it("logs once, with a short hash and not the workspace id, when a VM's process is gone while the backend thinks it runs", async () => {
		const { world, backend, logs } = setup();
		await backend.create(spec(ID));
		const [pid] = [...world.vms.keys()];
		world.killPid(pid, "SIGKILL");
		await backend.cpuPercentages();
		await backend.cpuPercentages();
		await new Promise((resolve) => setTimeout(resolve, 5));
		const exits = logs.filter((entry) => entry.message === "fc-vm-exit");
		assert.equal(exits.length, 1);
		assert.equal(exits[0].level, "warn");
		assert.equal(exits[0].id, shortHash(ID));
		assert.equal(exits[0].reason, "process-gone");
		assert.ok(!JSON.stringify(exits[0]).includes(ID));
	});

	it("adds the kernel, VMM and systemd lines that say why it went, and none of the workload's output", async () => {
		const { world, backend, logs } = setup({ extra: { scope: true } });
		await backend.create(spec(ID));
		const logPath = [...world.vms.values()][0].logPath;
		world.fs.put(logPath, {
			size: 1,
			content: Buffer.from(
				[
					"Running Firecracker v1.10.1",
					"user program printed: secret-customer-text",
					"2026-12-07T20:44:01.123456789 [anonymous-instance:main] ERROR vmm: Vmm exiting with error: device failure",
					"[  812.331900] Kernel panic - not syncing: Attempted to kill init!",
				].join("\n"),
			),
		});
		world.failCommand = (command, args) =>
			command === "journalctl" ? { stdout: Buffer.from("ytimesy-vm.scope: A process of this unit has been killed by the OOM killer.\nytimesy-vm.scope: Failed with result 'oom-kill'.\n"), stderr: Buffer.alloc(0), exitCode: 0 } : undefined;
		world.killPid([...world.vms.keys()][0], "SIGKILL");
		await backend.cpuPercentages();
		await new Promise((resolve) => setTimeout(resolve, 5));
		const exit = logs.find((entry) => entry.message === "fc-vm-exit");
		const text = [...exit.tail, ...exit.systemd].join("\n");
		assert.match(text, /Vmm exiting with error/);
		assert.match(text, /Kernel panic/);
		assert.match(text, /oom-kill/);
		assert.ok(!JSON.stringify(exit).includes("secret-customer-text"));
	});

	it("says oom-kill when the VM's cgroup recorded one", async () => {
		const files = {};
		const { world, backend, logs } = setup({ files, extra: { scope: true } });
		await backend.create(spec(ID));
		files[`${SLICE}/ytimesy-vm-${ID}.scope/memory.events`] = "oom 1\noom_kill 1\n";
		world.killPid([...world.vms.keys()][0], "SIGKILL");
		await backend.cpuPercentages();
		await new Promise((resolve) => setTimeout(resolve, 5));
		assert.equal(logs.find((entry) => entry.message === "fc-vm-exit")?.reason, "oom-kill");
	});

	it("does not take a live VMM for a dead one when its command line reads empty or fails while it is starting", async () => {
		for (const unreadable of ["", null]) {
			const world = createWorld();
			const logs = [];
			let reads = 0;
			const readProc = async (path) => {
				if (/\/cmdline$/.test(path) && reads++ < 3) {
					if (unreadable === null) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
					return unreadable;
				}
				return world.readProc(path);
			};
			const backend = createFirecrackerBackend(
				backendOptions(world, { readMeminfo: () => meminfo(50_000), readCgroup: cgroups({}), log: (entry) => logs.push(entry), scope: false, readProc }),
			);
			await backend.create(spec(ID));
			await backend.cpuPercentages();
			await new Promise((resolve) => setTimeout(resolve, 5));
			assert.deepEqual(logs.filter((entry) => entry.message === "fc-vm-exit"), [], `unreadable=${String(unreadable)}`);
			assert.equal([...world.vms.values()].every((vm) => vm.alive), true);
		}
	});

	it("logs nothing for a stop, a removal or a kill the agent asked for", async () => {
		const { backend, logs } = setup();
		await backend.create(spec(ID));
		await backend.create(spec(ID2));
		await backend.stop(ID);
		await backend.remove(ID2);
		await backend.cpuPercentages();
		assert.deepEqual(logs.filter((entry) => entry.message === "fc-vm-exit"), []);
	});
});

describe("the periodic line", () => {
	const fakeTimers = () => {
		const timers = [];
		return { timers, setIntervalFn: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; } };
	};
	const host = async (extra) => {
		const { backend, logs } = setup(extra);
		await backend.create(spec(ID));
		return { backend, logs, workspaces: { health: async () => ({ capacity: 45, freeSlots: 44, workspaces: 1 }) } };
	};

	it("is on every 30 s by default and merges capacity and free slots into one fc-memory line", async () => {
		const { backend, workspaces } = await host();
		const lines = [];
		const { timers, setIntervalFn } = fakeTimers();
		startMemoryTelemetry({ backend, workspaces, env: {}, log: (line) => lines.push(line), setIntervalFn });
		assert.equal(timers.length, 1);
		assert.equal(timers[0].ms, 30_000);
		assert.equal(TELEMETRY_DEFAULT_S, 30);
		await timers[0].fn();
		assert.equal(lines.length, 1);
		const entry = JSON.parse(lines[0]);
		assert.equal(entry.level, "info");
		assert.equal(entry.message, "fc-memory");
		assert.equal(entry.capacity, 45);
		assert.equal(entry.freeSlots, 44);
		assert.equal(entry.residentVms, 1);
		assert.equal(typeof entry.memAvailableMiB, "number");
	});

	it("logs nothing and starts no timer when WORKSPACE_HOST_FC_TELEMETRY_S is 0", async () => {
		const { backend, workspaces } = await host();
		const lines = [];
		const { timers, setIntervalFn } = fakeTimers();
		const started = startMemoryTelemetry({ backend, workspaces, env: { WORKSPACE_HOST_FC_TELEMETRY_S: "0" }, log: (line) => lines.push(line), setIntervalFn });
		assert.equal(started, null);
		assert.equal(timers.length, 0);
		assert.deepEqual(lines, []);
	});

	it("starts nothing for a backend without memory telemetry (Docker)", () => {
		const { timers, setIntervalFn } = fakeTimers();
		assert.equal(startMemoryTelemetry({ backend: { kind: "docker" }, workspaces: {}, env: {}, log() {}, setIntervalFn }), null);
		assert.equal(timers.length, 0);
	});

	it("keeps going when the health read fails, and carries no workspace id, secret or path", async () => {
		const { backend } = await host();
		const lines = [];
		const { timers, setIntervalFn } = fakeTimers();
		startMemoryTelemetry({ backend, workspaces: { health: async () => { throw new Error("boom"); } }, env: { WORKSPACE_HOST_FC_TELEMETRY_S: "10" }, log: (line) => lines.push(line), setIntervalFn });
		assert.equal(timers[0].ms, 10_000);
		await timers[0].fn();
		assert.equal(lines.length, 1);
		const text = lines[0];
		for (const forbidden of [ID, "token", "secret", "/fc/", "/var/", "Bearer"]) assert.ok(!text.includes(forbidden), `${forbidden} in ${text}`);
		assert.equal(JSON.parse(text).capacity, null);
	});

	it("reads the interval from the environment: 0 off, a bad value the default", () => {
		assert.equal(telemetryIntervalS({}), 30);
		assert.equal(telemetryIntervalS({ WORKSPACE_HOST_FC_TELEMETRY_S: "0" }), 0);
		assert.equal(telemetryIntervalS({ WORKSPACE_HOST_FC_TELEMETRY_S: "5" }), 5);
		assert.equal(telemetryIntervalS({ WORKSPACE_HOST_FC_TELEMETRY_S: "soon" }), 30);
		assert.equal(telemetryIntervalS({ WORKSPACE_HOST_FC_TELEMETRY_S: "-4" }), 30);
	});
});

describe("small readers", () => {
	it("turns cgroup bytes into MiB and reads the oom_kill counter", () => {
		assert.equal(cgroupMiB(`${3 * MiB}\n`), 3);
		assert.equal(cgroupMiB("max\n"), null);
		assert.equal(cgroupMiB(""), null);
		assert.equal(oomKillCount("low 0\noom 2\noom_kill 2\n"), 2);
		assert.equal(oomKillCount("low 0\n"), 0);
	});
	it("takes nearest-rank percentiles", () => {
		assert.equal(percentile([], 95), 0);
		assert.equal(percentile([5], 50), 5);
		assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
		assert.equal(percentile([10, 1, 9, 2, 8, 3, 7, 4, 6, 5], 95), 10);
	});
	it("hashes a workspace id to eight hex characters", () => {
		assert.match(shortHash(ID), /^[0-9a-f]{8}$/);
		assert.notEqual(shortHash(ID), shortHash(ID2));
	});
});
