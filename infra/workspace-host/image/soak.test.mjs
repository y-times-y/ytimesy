// The soak driver, proven offline: the real HTTP agent (server.mjs, signatures and all) with its idle reaper on the
// Firecracker backend over the fake host world (firecracker-world.mjs), with a fake guest that answers the driver's
// commands and a memory model (RSS grows with work, falls with a trim). Time is compressed (timeScale) so a 30 minute
// soak takes seconds. Each knob breaks one thing a real host could get wrong, and the verdict must notice.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DENSITY } from "../density.mjs";
import { createFirecrackerBackend } from "../firecracker.mjs";
import { backendOptions, createWorld } from "../firecracker-world.mjs";
import { createHostClient } from "./acceptance.mjs";
import {
	BUSY_KINDS,
	CSV_COLUMNS,
	DEFAULTS,
	busyCommand,
	createHostProbe,
	csvRow,
	effectiveTimes,
	evaluate,
	mulberry32,
	parseSoakArgs,
	runSoak,
	scaledDensity,
	startSoakHost,
	verdictTable,
} from "./soak.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIB = 1024 * 1024;
const TOTAL_MIB = 63_256;
const argvCommand = (request) => (request.argv?.[0] === "bash" && request.argv?.[3] === "workspace-exec" ? request.argv[4] : null);
const text = (stdout, extra = {}) => ({ stdout: Buffer.from(stdout), ...extra });
const meminfo = (availableMiB) => `MemTotal: ${TOTAL_MIB * 1024} kB\nMemAvailable: ${availableMiB * 1024} kB\n`;

/** What each kind of busy step does to a VMM's resident memory in the fake (MiB it climbs to at least). */
const KIND_RSS = { checkout: 1100, typecheck: 900, bigwrite: 700, memtouch: 1300 };

/** The fake guest: answers the soak's tagged commands and drives the fake VMM's RSS. */
function soakGuest(world, behavior) {
	const rss = (vm) => world.rssMiB.get(vm.pid) ?? 250;
	const setRss = (vm, value) => world.rssMiB.set(vm.pid, Math.min(value, 4300));
	world.guestExec = (request, _io, vm) => {
		const command = argvCommand(request);
		if (command === null) return undefined;
		const tag = /^# soak:(\S+)/.exec(command);
		if (!tag) return undefined;
		const kind = tag[1];
		if (kind === "tool" && behavior.toolFailEvery && (behavior.toolCalls = (behavior.toolCalls ?? 0) + 1) % behavior.toolFailEvery === 0) return { exitCode: 1, stderr: Buffer.from("tool failed") };
		if (KIND_RSS[kind]) setRss(vm, behavior.leak ? rss(vm) + 500 : Math.max(rss(vm), KIND_RSS[kind]));
		return text(`${kind} done\n`);
	};
	// A trim hands the idle machine's memory back (what the balloon does), unless the behavior says it leaks.
	world.duringTrim = (vm) => {
		if (!behavior.leak && !behavior.trimDoesNothing) world.rssMiB.set(vm.pid, Math.max(300, Math.round((world.rssMiB.get(vm.pid) ?? 250) * 0.35)));
	};
	world.guestFreeMiB = 3000;
}

/** The host: agent with its reaper, fake world, a memory model for the host, and the driver's probes. */
async function withSoakHost(behavior, work, { timeScale = 1000, density = {}, available = null } = {}) {
	const world = createWorld();
	soakGuest(world, behavior);
	const state = { available };
	const events = [];
	const sumRss = () => [...world.vms.values()].filter((vm) => vm.alive).reduce((sum, vm) => sum + (world.rssMiB.get(vm.pid) ?? 250), 0);
	const readMeminfo = () => meminfo(state.available ?? Math.max(1000, TOTAL_MIB - 4000 - sumRss()));
	const backend = createFirecrackerBackend(
		backendOptions(world, {
			readMeminfo,
			log: (entry) => events.push(entry),
			sleep: async () => {},
			now: Date.now,
			statfs: () => ({ bavail: 900_000, bsize: MIB }),
		}),
	);
	const host = await startSoakHost({
		backend,
		reapMs: 30_000 / timeScale,
		workspaceOptions: { diskFreeMiB: () => 900_000, density: { ...scaledDensity(DENSITY, timeScale), ...density } },
	});
	const client = createHostClient({ url: host.url, signingKey: host.signingKey });
	// id -> the newest fake VMM of that machine: its config file lives in the machine's directory.
	const vmOf = async (id) => [...world.vms.values()].reverse().find((candidate) => (candidate.configPath ?? "").includes(`/${id}/`));
	const probe = {
		vmRssMiB: async (id) => {
			const vm = await vmOf(id);
			return vm?.alive ? (world.rssMiB.get(vm.pid) ?? 250) : null;
		},
	};
	try {
		return await work({ host, world, backend, client, probe, state, events, telemetry: () => backend.memoryTelemetry() });
	} finally {
		await host.close();
	}
}

const quick = { vms: 6, minutes: 40, size: "small", seed: 7, timeScale: 1000, sampleMs: 30_000, growthLimit: 1.6, retryMs: 60_000 };
async function drive(env, options = {}, extra = {}) {
	const lines = [];
	const csv = [];
	const outcome = await runSoak({
		client: env.client,
		telemetry: extra.telemetry ?? env.telemetry,
		probe: env.probe,
		backendEvents: () => env.events,
		options: { ...quick, ...options },
		out: (line) => lines.push(line),
		err: () => {},
		csv: { write: (line) => csv.push(line) },
		secrets: [env.host.signingKey],
	});
	return { ...outcome, lines, csv };
}
const failedChecks = (outcome) => outcome.verdict.checks.filter((check) => !check.ok).map((check) => check.name);

describe("the pure parts", () => {
	it("the seeded generator is deterministic, stays in [0, 1) and differs by seed", () => {
		const a = mulberry32(5);
		const b = mulberry32(5);
		const first = Array.from({ length: 6 }, () => a());
		assert.deepEqual(first, Array.from({ length: 6 }, () => b()));
		assert.ok(first.every((value) => value >= 0 && value < 1));
		assert.notDeepEqual(first, Array.from({ length: 6 }, mulberry32(6)));
	});

	it("durations are divided by the time scale, the defaults are the ones the brief asks for", () => {
		assert.equal(DEFAULTS.vms, 48);
		assert.equal(DEFAULTS.minutes, 30);
		assert.equal(DEFAULTS.size, "medium");
		const real = effectiveTimes({ ...DEFAULTS, timeScale: 1 });
		assert.deepEqual([real.busyMs, real.idleMs], [[20_000, 90_000], [30_000, 240_000]]);
		assert.equal(real.runMs, 30 * 60_000);
		assert.equal(real.sampleMs, 30_000);
		assert.equal(real.retryMs, 60_000);
		const fast = effectiveTimes({ ...DEFAULTS, timeScale: 100 });
		assert.deepEqual([fast.busyMs, fast.idleMs], [[200, 900], [300, 2400]]);
		assert.equal(fast.runMs, 18_000);
	});

	it("the agent's own idle thresholds shrink with the scale, and not at scale 1", () => {
		assert.deepEqual(scaledDensity(DENSITY, 1), DENSITY);
		const scaled = scaledDensity(DENSITY, 100);
		assert.equal(scaled.idleTrimMs, DENSITY.idleTrimMs / 100);
		assert.equal(scaled.idleStopMs, DENSITY.idleStopMs / 100);
		assert.equal(scaled.pressureIdleStopMs, DENSITY.pressureIdleStopMs / 100);
		assert.equal(scaled.maxResident, DENSITY.maxResident);
	});

	it("every busy kind is a tagged command that does what the name says", () => {
		assert.deepEqual(BUSY_KINDS, ["checkout", "typecheck", "bigwrite", "memtouch"]);
		for (const kind of BUSY_KINDS) assert.match(busyCommand(kind), new RegExp(`^# soak:${kind}\\n`));
		assert.match(busyCommand("checkout"), /git init/);
		assert.match(busyCommand("checkout"), /git add -A/);
		assert.match(busyCommand("checkout"), /commit/);
		assert.match(busyCommand("typecheck"), /acceptance-workload\.mjs/);
		assert.match(busyCommand("typecheck"), /--steps gen,tsc_fetch,tsc/);
		assert.match(busyCommand("bigwrite"), /count=300/);
		assert.match(busyCommand("memtouch"), /--mem-mb 1024/);
		assert.match(busyCommand("tool"), /^# soak:tool\n/);
		assert.throws(() => busyCommand("nope"), /unknown busy kind/);
	});

	it("a CSV row has one value per column, null becomes empty", () => {
		const row = csvRow({ t: 30, resident: 40, memAvailableMiB: null, pressure: "normal" });
		assert.equal(row.split(",").length, CSV_COLUMNS.length);
		assert.equal(row.split(",")[CSV_COLUMNS.indexOf("memAvailableMiB")], "");
		assert.equal(row.split(",")[CSV_COLUMNS.indexOf("resident")], "40");
	});

	it("the command line: defaults, flags, and refusals of what the driver cannot do", () => {
		const args = parseSoakArgs(["--inproc", "--vms", "40", "--minutes", "10", "--size", "small", "--seed", "9", "--time-scale", "20", "--csv", "x.csv"]);
		assert.deepEqual([args.inproc, args.vms, args.minutes, args.size, args.seed, args.timeScale, args.csv], [true, 40, 10, "small", 9, 20, "x.csv"]);
		const plain = parseSoakArgs(["--inproc"]);
		assert.deepEqual([plain.vms, plain.minutes, plain.size, plain.seed, plain.timeScale], [48, 30, "medium", DEFAULTS.seed, 1]);
		assert.throws(() => parseSoakArgs(["--inproc", "--size", "ultra"]), /--size must be small or medium/);
		assert.throws(() => parseSoakArgs(["--inproc", "--vms", "0"]), /--vms/);
		assert.throws(() => parseSoakArgs(["--inproc", "--minutes", "-3"]), /--minutes/);
		assert.throws(() => parseSoakArgs([]), /--inproc/);
	});
});

describe("the verdict", () => {
	const sample = (t, extra = {}) => ({ t, residentVms: 40, memAvailableMiB: 20_000, sumVmmRssMiB: 40 * 600, slicePeakMiB: 30_000, oomKills: 0, pressure: "normal", ...extra });
	const base = (over = {}) => ({
		samples: Array.from({ length: 40 }, (_, index) => sample(index * 30)),
		execs: 1000,
		execFailures: 0,
		unexpectedExits: [],
		finalProbeFailures: [],
		oomEvents: [],
		trimPairs: [{ before: 1000, after: 400 }, { before: 1200, after: 500 }, { before: 900, after: 450 }],
		restartLatenciesMs: [1100, 1300],
		refusals: 0,
		admitted: 48,
		requested: 48,
		cleanupFailures: [],
		...over,
	});
	const th = { maxExecFailureRate: 0.01, growthLimit: 1.15, minHostFreeMiB: 2048, comparableBand: 0.3 };
	const grow = (factor) => Array.from({ length: 40 }, (_, index) => sample(index * 30, { sumVmmRssMiB: 40 * 600 * (index >= 30 ? factor : 1) }));

	it("a steady run passes every check", () => {
		const verdict = evaluate(base(), th);
		assert.equal(verdict.ok, true, JSON.stringify(verdict.checks.filter((check) => !check.ok)));
	});

	it("a lost VM fails: a final probe that failed, or a VMM that died without the agent stopping it", () => {
		assert.deepEqual(evaluate(base({ finalProbeFailures: ["soak-x-03"] }), th).checks.filter((check) => !check.ok).map((check) => check.name), ["no VM lost"]);
		assert.equal(evaluate(base({ unexpectedExits: [{ id: "ab", reason: "process-gone" }] }), th).ok, false);
	});

	it("an OOM kill fails, whether the telemetry counted it or the exit line named it", () => {
		assert.equal(evaluate(base({ samples: [...base().samples, sample(1200, { oomKills: 1 })] }), th).ok, false);
		assert.equal(evaluate(base({ oomEvents: [{ id: "ab", reason: "oom-kill" }] }), th).ok, false);
	});

	it("the exec failure rate must stay under 1 percent", () => {
		assert.equal(evaluate(base({ execFailures: 9 }), th).ok, true);
		assert.equal(evaluate(base({ execFailures: 10 }), th).ok, false);
		assert.equal(evaluate(base({ execs: 0, execFailures: 0 }), th).ok, false, "no work done is not a pass");
	});

	it("memory per resident VM may grow 15 percent from the second to the last quarter, not more", () => {
		assert.equal(evaluate(base({ samples: grow(1.14) }), th).ok, true);
		const bad = evaluate(base({ samples: grow(1.16) }), th);
		assert.equal(bad.ok, false);
		assert.ok(bad.checks.some((check) => !check.ok && /final quarter/.test(check.name)));
	});

	it("the growth check is skipped, not failed, when the resident count is not comparable", () => {
		const samples = Array.from({ length: 40 }, (_, index) => sample(index * 30, { residentVms: index >= 30 ? 10 : 40, sumVmmRssMiB: (index >= 30 ? 10 : 40) * 600 * (index >= 30 ? 2 : 1) }));
		const verdict = evaluate(base({ samples }), th);
		const check = verdict.checks.find((item) => /final quarter/.test(item.name));
		assert.equal(check.skipped, true);
		assert.equal(verdict.ok, true);
	});

	it("idle memory must fall after a trim (median), and the check is skipped with too few idle periods", () => {
		assert.equal(evaluate(base({ trimPairs: [{ before: 900, after: 950 }, { before: 800, after: 820 }, { before: 700, after: 710 }] }), th).ok, false);
		const few = evaluate(base({ trimPairs: [{ before: 900, after: 950 }] }), th);
		assert.equal(few.checks.find((check) => /idle memory/.test(check.name)).skipped, true);
		assert.equal(few.ok, true);
	});

	it("the host must keep free memory: backpressure has to engage before the kernel's OOM", () => {
		assert.equal(evaluate(base({ samples: [...base().samples, sample(1200, { memAvailableMiB: 1500 })] }), th).ok, false);
		assert.equal(evaluate(base({ samples: [...base().samples, sample(1200, { memAvailableMiB: 2100 })] }), th).ok, true);
	});

	it("nothing admitted fails, and a leftover machine after cleanup fails", () => {
		assert.equal(evaluate(base({ admitted: 0 }), th).ok, false);
		assert.equal(evaluate(base({ cleanupFailures: ["soak-x-02: still there"] }), th).ok, false);
	});

	it("the table lists every check with PASS, FAIL or SKIP and the measurements", () => {
		const verdict = evaluate(base({ trimPairs: [] }), th);
		const table = verdictTable(verdict, { admitted: 48, requested: 48, refusals: 3, restarts: 5 });
		assert.match(table, /PASS\s+no VM lost/);
		assert.match(table, /SKIP\s+idle memory/);
		assert.match(table, /VMs admitted 48 of 48, refusals 3, restarts 5/);
		assert.match(table, /VERDICT: PASS/);
		assert.match(verdictTable(evaluate(base({ execFailures: 50 }), th), {}), /VERDICT: FAIL/);
	});
});

describe("the driver against a healthy fake host", () => {
	it("keeps every VM through busy and idle turns, trims idle ones, writes a CSV, leaks no secret and cleans up", async () => {
		await withSoakHost({}, async (env) => {
			const outcome = await drive(env);
			assert.equal(outcome.ok, true, JSON.stringify(outcome.verdict.checks.filter((check) => !check.ok)));
			assert.equal(outcome.report.admitted, 6);
			assert.equal(outcome.report.finalProbeFailures.length, 0);
			assert.ok(outcome.report.execs > 100, `execs ${outcome.report.execs}`);
			assert.ok(outcome.report.samples.length >= 8, `samples ${outcome.report.samples.length}`);
			// The reaper trimmed idle machines and their memory fell.
			assert.ok(env.world.log.filter((entry) => entry[0] === "guest" && entry[1] === "trim").length > 0, "the reaper trimmed idle machines");
			assert.ok(outcome.report.trimPairs.length >= 3, `trim pairs ${outcome.report.trimPairs.length}`);
			const fell = outcome.report.trimPairs.filter((pair) => pair.after < pair.before).length;
			assert.ok(fell / outcome.report.trimPairs.length >= 0.8, `idle memory fell after ${fell} of ${outcome.report.trimPairs.length} trims`);
			// CSV: a header then one row per sample.
			assert.equal(outcome.csv[0], CSV_COLUMNS.join(","));
			assert.equal(outcome.csv.length, outcome.report.samples.length + 1);
			assert.ok(outcome.csv.slice(1).every((line) => line.split(",").length === CSV_COLUMNS.length));
			// The summary line is JSON and names the verdict; nothing printed holds the signing key.
			const summary = JSON.parse(outcome.lines.at(-1));
			assert.equal(summary.summary, true);
			assert.equal(summary.ok, true);
			assert.ok(!outcome.lines.join("\n").includes(env.host.signingKey));
			// Cleanup: everything it made is gone.
			assert.deepEqual(await env.backend.listIds(), []);
		});
	});

	it("is deterministic in what it asks for: the same seed picks the same busy kinds in the same order per VM", async () => {
		const kinds = async () => {
			const seen = new Map();
			await withSoakHost({}, async (env) => {
				env.world.guestExec = ((inner) => (request, io, vm) => {
					const tag = /^# soak:(checkout|typecheck|bigwrite|memtouch)/.exec(argvCommand(request) ?? "");
					if (tag) seen.set(vm.config.vsock.uds_path, [...(seen.get(vm.config.vsock.uds_path) ?? []), tag[1]]);
					return inner(request, io, vm);
				})(env.world.guestExec);
				await drive(env, { minutes: 10, vms: 3 });
			});
			return [...seen.values()].map((list) => list.slice(0, 3));
		};
		const first = (await kinds()).sort();
		const second = (await kinds()).sort();
		assert.deepEqual(first, second);
		assert.ok(first.length === 3 && first.every((list) => list.length >= 2), JSON.stringify(first));
	});

	it("restarts a VM the reaper stopped, counts it, times it, and loses nothing", async () => {
		await withSoakHost({}, async (env) => {
			// The reaper stops a machine idle 100 ms (a compressed 100 s), so many idle periods end in a cold start.
			const outcome = await drive(env, { minutes: 40 });
			assert.equal(outcome.ok, true, JSON.stringify(outcome.verdict.checks.filter((check) => !check.ok)));
			assert.ok(outcome.report.restarts > 0, `restarts ${outcome.report.restarts}`);
			assert.ok(outcome.report.restartLatenciesMs.length > 0);
			assert.equal(outcome.report.finalProbeFailures.length, 0);
		}, { density: { idleStopMs: 100 } });
	});
});

describe("admission and backpressure", () => {
	it("counts refusals while the host is under pressure, retries, and ends with every VM admitted once memory is back", async () => {
		await withSoakHost({}, async (env) => {
			setTimeout(() => (env.state.available = null), 250);
			const outcome = await drive(env, { minutes: 40 });
			assert.ok(outcome.report.refusals > 0, `refusals ${outcome.report.refusals}`);
			assert.equal(outcome.report.admitted, 6, "all admitted after the retry");
			assert.equal(outcome.ok, true, JSON.stringify(outcome.verdict.checks.filter((check) => !check.ok)));
		}, { available: 9_000 });
	});

	it("keeps going with the VMs it got when the host never admits the rest", async () => {
		await withSoakHost({}, async (env) => {
			const outcome = await drive(env, { minutes: 20, vms: 4 });
			assert.equal(outcome.report.admitted, 0);
			assert.ok(outcome.report.refusals >= 4);
			assert.equal(outcome.ok, false, "nothing admitted is not a pass");
			assert.deepEqual(failedChecks(outcome).includes("some VMs admitted"), true);
		}, { available: 9_000 });
	});
});

describe("each fault the verdict has to notice", () => {
	it("a VMM that dies without the agent stopping it is a lost VM", async () => {
		await withSoakHost({}, async (env) => {
			setTimeout(() => {
				const victim = [...env.world.vms.values()].find((vm) => vm.alive);
				victim.alive = false;
			}, 700);
			const outcome = await drive(env, { minutes: 40 });
			assert.ok(outcome.report.unexpectedExits.length >= 1, JSON.stringify(outcome.report.unexpectedExits));
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome).includes("no VM lost"));
		});
	});

	it("exec failures above 1 percent fail the run", async () => {
		await withSoakHost({ toolFailEvery: 5 }, async (env) => {
			const outcome = await drive(env);
			assert.ok(outcome.report.execFailures > 0);
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome).some((name) => /exec failure rate/.test(name)));
		});
	});

	it("memory that keeps growing (a leak: nothing is given back) fails the final-quarter check", async () => {
		await withSoakHost({ leak: true }, async (env) => {
			const outcome = await drive(env, { growthLimit: 1.15 });
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome).some((name) => /final quarter/.test(name)), failedChecks(outcome).join(" | "));
		});
	});

	it("a trim that gives nothing back fails the idle-memory check", async () => {
		await withSoakHost({ trimDoesNothing: true }, async (env) => {
			const outcome = await drive(env);
			assert.ok(failedChecks(outcome).some((name) => /idle memory/.test(name)), failedChecks(outcome).join(" | "));
		});
	});

	it("an OOM kill the telemetry reports fails the run", async () => {
		await withSoakHost({}, async (env) => {
			let calls = 0;
			const outcome = await drive(env, {}, { telemetry: () => ({ ...env.backend.memoryTelemetry(), oomKills: ++calls === 4 ? 1 : 0 }) });
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome).includes("no OOM kill"));
		});
	});

	it("a host that runs out of memory before admission refuses fails the free-memory check", async () => {
		await withSoakHost({}, async (env) => {
			setTimeout(() => (env.state.available = 1_200), 600);
			setTimeout(() => (env.state.available = null), 900);
			const outcome = await drive(env);
			assert.ok(failedChecks(outcome).some((name) => /host kept/.test(name)), failedChecks(outcome).join(" | "));
		});
	});
});

describe("the real host probe", () => {
	const files = {
		"/sys/fs/cgroup/ytimesy-vms.slice/ytimesy-vm-soak-a.scope/cgroup.procs": "4242\n",
		"/proc/4242/cmdline": "/usr/local/bin/firecracker\0--api-sock\0/x",
		"/proc/4242/status": "Name:\tfirecracker\nVmRSS:\t1048576 kB\n",
		"/proc/900/cmdline": "/usr/local/bin/firecracker\0--api-sock\0/var/lib/ytimesy-fc/machines/soak-b/api.sock",
		"/proc/900/status": "Name:\tfirecracker\nVmRSS:\t524288 kB\n",
		"/proc/901/cmdline": "node\0server.mjs",
		"/proc/901/status": "VmRSS:\t99999 kB\n",
	};
	const readFile = (path) => {
		if (!(path in files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		return files[path];
	};
	const probe = createHostProbe({ readFile, listProc: () => ["1", "900", "901", "self"] });

	it("reads a VM's resident memory through its scope's process list", async () => {
		assert.equal(await probe.vmRssMiB("soak-a"), 1024);
	});

	it("without a scope it finds the firecracker process that names the machine", async () => {
		assert.equal(await probe.vmRssMiB("soak-b"), 512);
	});

	it("answers null for a machine it cannot find", async () => {
		assert.equal(await probe.vmRssMiB("soak-zzz"), null);
	});
});

describe("the command line", () => {
	const run = (...args) => spawnSync(process.execPath, [join(HERE, "soak.mjs"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });

	it("--help prints the usage and exits 0", () => {
		const result = run("--help");
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stderr, /--inproc/);
		assert.match(result.stderr, /--vms N/);
		assert.match(result.stderr, /--minutes M/);
	});

	it("without --inproc it says why and exits 2 (the soak needs the agent's reaper and its memory telemetry)", () => {
		const result = run("--vms", "10");
		assert.equal(result.status, 2);
		assert.match(result.stderr, /--inproc/);
	});

	it("a bad value exits 2 with the reason", () => {
		const result = run("--inproc", "--size", "ultra");
		assert.equal(result.status, 2);
		assert.match(result.stderr, /--size must be small or medium/);
	});
});
