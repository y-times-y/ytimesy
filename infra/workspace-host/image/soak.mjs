#!/usr/bin/env node
// Soak driver for a Firecracker workspace host: 40 to 60 workspaces cycling busy and idle on ONE host for about 30
// minutes, to show that memory does not grow without bound, that the idle trim (guest caches dropped, balloon
// inflated) gives memory back, that admission and backpressure engage before the kernel's OOM killer, and that no VM
// is lost. It exists because a 10 minute burst (the GitHub budget ends every load test after about 10 minutes) cannot
// show slow growth, and because the first 100-user burst (2026-12-06) lost a whole host to one memory spike.
//
//   node infra/workspace-host/image/soak.mjs --inproc [--vms 48] [--minutes 30] [--size medium] [--seed 1]
//
// It runs the host agent IN THIS PROCESS on the Firecracker backend (the agent on the box stopped), with the agent's
// own idle reaper running, and drives it over HTTP exactly like the edge does (acceptance.mjs). It needs --inproc
// because the verdict reads the backend's own memory telemetry (firecracker.mjs memoryTelemetry(): host memory, VMM
// RSS, the VM slice's cgroup, OOM kills, balloon) and the reaper is what stops and trims idle machines.
//
// Each admitted VM loops until the time is up: a BUSY turn of 20 to 90 s (one of a checkout-like step, a type-check
// from the acceptance workload, a 300 MB file write, a 1 GiB memory touch, then light tool calls until the turn's
// time is used) then IDLE for 30 to 240 s (so the 60 s trim and the reaper's stop both happen; a stopped machine is
// started again by its next call and the latency is timed). Every 30 s the driver samples the host and writes a CSV
// row. At the end it probes every VM (it must still answer), removes them, and prints a verdict table:
// PASS or FAIL against: no VM lost, no OOM kill, final-quarter memory per VM not more than 15 percent above the
// second quarter, exec failures under 1 percent, idle memory falling after a trim, the host keeping free memory.
// Exit code 1 on FAIL. Stdout: one JSON line per sample and a final summary line; stderr: a rolling line and the table.
//
// --time-scale N divides every duration by N (rehearsals and the offline tests: a 30 minute soak in seconds); the
// agent's idle thresholds are divided too. Leave it at 1 on a real host.
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { DENSITY } from "../density.mjs";
import { VM_SLICE, vmScopeUnit } from "../firecracker-scope.mjs";
import { HostError, SIZES, createHostClient, scrubber, startInProcessHost, stats } from "./acceptance.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKLOAD_PATH = join(HERE, "acceptance-workload.mjs");

export const DEFAULTS = {
	vms: 48,
	minutes: 30,
	size: "medium",
	seed: 1,
	timeScale: 1,
	/** Real-time values: effectiveTimes() divides them by timeScale. */
	busyMs: [20_000, 90_000],
	idleMs: [30_000, 240_000],
	toolGapMs: [1_500, 4_000],
	sampleMs: 30_000,
	reapMs: 30_000,
	retryMs: 60_000,
	/** The agent's idle trim threshold (density.mjs idleTrimMs) and the margin after which a trim must have happened. */
	trimSettleMs: 5_000,
	execTimeoutMs: 900_000,
	/** Thresholds of the verdict. */
	maxExecFailureRate: 0.01,
	growthLimit: 1.15,
	/** The resident count of the second and last quarter may differ by this much for the growth check to be comparable. */
	comparableBand: 0.3,
	minHostFreeMiB: 2048,
	prefix: "soak",
};

export const BUSY_KINDS = ["checkout", "typecheck", "bigwrite", "memtouch"];

// ---------------------------------------------------------------------------------------------------------------
// Small pure helpers.

/** A seeded generator in [0, 1) (mulberry32): the same seed gives the same sequence. */
export function mulberry32(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Every duration of a run in effective milliseconds (the options hold real-time values; the scale divides them). */
export function effectiveTimes(options) {
	const scale = Number(options.timeScale) > 0 ? Number(options.timeScale) : 1;
	const divide = (value) => value / scale;
	const pair = (range) => range.map(divide);
	return {
		scale,
		runMs: divide(options.minutes * 60_000),
		busyMs: pair(options.busyMs ?? DEFAULTS.busyMs),
		idleMs: pair(options.idleMs ?? DEFAULTS.idleMs),
		toolGapMs: pair(options.toolGapMs ?? DEFAULTS.toolGapMs),
		sampleMs: divide(options.sampleMs ?? DEFAULTS.sampleMs),
		reapMs: divide(options.reapMs ?? DEFAULTS.reapMs),
		retryMs: divide(options.retryMs ?? DEFAULTS.retryMs),
		settleMs: divide(options.trimSettleMs ?? DEFAULTS.trimSettleMs),
		execTimeoutMs: options.execTimeoutMs ?? DEFAULTS.execTimeoutMs,
	};
}

/** The agent's idle thresholds (stop, stop under pressure, trim) divided by the time scale; the rest untouched. */
export function scaledDensity(density, scale) {
	const divisor = Number(scale) > 0 ? Number(scale) : 1;
	return { ...density, idleStopMs: density.idleStopMs / divisor, pressureIdleStopMs: density.pressureIdleStopMs / divisor, idleTrimMs: density.idleTrimMs / divisor };
}

const range = (rng, [low, high]) => low + rng() * (high - low);
const pick = (rng, list) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const median = (values) => {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const round1 = (value) => (value === null || value === undefined ? null : Number(value.toFixed(1)));
const percent = (fraction) => `${Number((fraction * 100).toFixed(1))} percent`;

// ---------------------------------------------------------------------------------------------------------------
// What runs inside a VM. Every command starts with a "# soak:<tag>" comment (ignored by bash; it names the command
// for the offline fake guest and for the host's logs).

const GENERATE_TREE = `node -e '
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const dirs = 200, per = 100, size = 20 * 1024; // 20,000 files of 20 KiB: about 400 MB of small files
const buffer = Buffer.allocUnsafe(size);
for (let d = 0; d < dirs; d++) {
  const dir = path.join("soak-tree", "d" + d);
  fs.mkdirSync(dir, { recursive: true });
  for (let f = 0; f < per; f++) { crypto.randomFillSync(buffer); fs.writeFileSync(path.join(dir, "f" + f + ".ts"), buffer); }
}'`;

/** The shell command of one busy step. "tool" is the light call an agent makes between heavy steps. */
export function busyCommand(kind) {
	switch (kind) {
		case "checkout":
			// A checkout reads and writes many small files once: the page cache holds the tree, git's objects and its index.
			return `# soak:checkout
set -e
cd /workspace
rm -rf soak-tree
${GENERATE_TREE}
cd soak-tree
git init -q
git add -A
git -c core.compression=1 -c user.email=soak@example.test -c user.name=soak commit -qm soak
git status --short | wc -l
find . -path ./.git -prune -o -type f -print | head -n 4000 | xargs cat > /dev/null`;
		case "typecheck":
			return `# soak:typecheck
set -e
cd /workspace
node /workspace/acceptance-workload.mjs --dir /workspace/soak-wl --cpus 2 --lines 120000 --files 300 --steps gen,tsc_fetch,tsc --json | tail -n 1`;
		case "bigwrite":
			return `# soak:bigwrite
set -e
cd /workspace
dd if=/dev/urandom of=soak-big bs=1M count=300 conv=fsync status=none
sha256sum soak-big | cut -c1-16
rm -f soak-big`;
		case "memtouch":
			// Touches 1 GiB and exits: the guest frees it, the host's resident memory for the VM stays until a trim.
			return `# soak:memtouch
set -e
node /workspace/acceptance-workload.mjs --dir /workspace/soak-wl --cpus 1 --steps mem --mem-mb 1024 --json | tail -n 1`;
		case "tool":
			return `# soak:tool
git -C /workspace/soak-tree status --short 2>/dev/null | head -n 5
ls /workspace | head -n 20 > /dev/null
echo ok`;
		case "ping":
			return "# soak:ping\ntrue";
		default:
			throw new Error(`unknown busy kind: ${kind}`);
	}
}

// ---------------------------------------------------------------------------------------------------------------
// The CSV.

export const CSV_COLUMNS = [
	"t",
	"admitted",
	"refusals",
	"restarts",
	"execs",
	"execFailures",
	"resident",
	"booting",
	"stopped",
	"memAvailableMiB",
	"memTotalMiB",
	"sumVmmRssMiB",
	"rssPerVmMiB",
	"p50VmmRssMiB",
	"p95VmmRssMiB",
	"maxVmmRssMiB",
	"sliceCurrentMiB",
	"slicePeakMiB",
	"balloonInflatedMiB",
	"trimmedVms",
	"reservedMiB",
	"pressure",
	"capacity",
	"freeSlots",
	"trims",
	"admissionRefusals",
	"oomKills",
];

/** One CSV line of a sample (null or missing becomes empty). */
export function csvRow(sample) {
	return CSV_COLUMNS.map((column) => {
		const value = column === "resident" ? (sample.resident ?? sample.residentVms) : sample[column];
		return value === null || value === undefined ? "" : String(value);
	}).join(",");
}

// ---------------------------------------------------------------------------------------------------------------
// The verdict.

/**
 * PASS or FAIL from what a run measured. `report`: samples, execs, execFailures, unexpectedExits, finalProbeFailures,
 * oomEvents, trimPairs [{before, after}], restartLatenciesMs, refusals, admitted, requested, cleanupFailures.
 * Checks that cannot be judged (too little data) are marked skipped and do not fail the run.
 */
export function evaluate(report, thresholds = {}) {
	const th = { ...DEFAULTS, ...thresholds };
	const checks = [];
	const add = (name, ok, detail, skipped = false) => checks.push({ name, ok: Boolean(ok), ...(skipped ? { skipped: true } : {}), ...(detail === undefined ? {} : { detail }) });
	const samples = report.samples ?? [];
	const loaded = samples.filter((sample) => (sample.residentVms ?? 0) > 0 && Number.isFinite(sample.sumVmmRssMiB));

	add("some VMs admitted", (report.admitted ?? 0) > 0, `${report.admitted ?? 0} of ${report.requested ?? "?"}`);

	const lost = [...(report.finalProbeFailures ?? []), ...(report.unexpectedExits ?? []).map((exit) => `exit ${exit.id} (${exit.reason})`)];
	add("no VM lost", lost.length === 0, lost.length ? lost.slice(0, 5).join(", ") : "0");

	const oomKills = samples.reduce((sum, sample) => sum + (sample.oomKills ?? 0), 0) + (report.oomEvents ?? []).length;
	add("no OOM kill", oomKills === 0, String(oomKills));

	const failures = report.execFailures ?? 0;
	const execs = report.execs ?? 0;
	add(`exec failure rate under ${percent(th.maxExecFailureRate)}`, execs > 0 && failures / execs < th.maxExecFailureRate, execs ? `${failures} of ${execs} (${percent(failures / execs)})` : "no exec ran");

	// Memory per resident VM: the last quarter against the second (the first is the ramp up, the third the middle).
	const growthName = `memory per resident VM: final quarter within ${percent(th.growthLimit - 1)} of the second`;
	const times = loaded.map((sample) => sample.t);
	const start = Math.min(...times);
	const quarter = (Math.max(...times) - start) / 4;
	const inQuarter = (index) => loaded.filter((sample) => (quarter > 0 ? Math.min(3, Math.floor((sample.t - start) / quarter)) : 0) === index);
	const second = inQuarter(1);
	const last = inQuarter(3);
	if (!second.length || !last.length) add(growthName, true, "too few samples to compare", true);
	else {
		const residentSecond = mean(second.map((sample) => sample.residentVms));
		const residentLast = mean(last.map((sample) => sample.residentVms));
		const perVm = (list) => mean(list.map((sample) => sample.sumVmmRssMiB / sample.residentVms));
		if (Math.abs(residentLast - residentSecond) / residentSecond > th.comparableBand) add(growthName, true, `resident count differs too much (${round1(residentSecond)} against ${round1(residentLast)})`, true);
		else {
			const ratio = perVm(last) / perVm(second);
			add(growthName, ratio <= th.growthLimit, `${round1(perVm(second))} then ${round1(perVm(last))} MiB per VM (x${ratio.toFixed(2)})`);
		}
	}

	const pairs = report.trimPairs ?? [];
	if (pairs.length < 3) add("idle memory falls after a trim", true, `${pairs.length} idle periods long enough to trim (need 3)`, true);
	else {
		const before = median(pairs.map((pair) => pair.before));
		const after = median(pairs.map((pair) => pair.after));
		add("idle memory falls after a trim", after < before, `median ${round1(before)} to ${round1(after)} MiB over ${pairs.length} idle periods`);
	}

	const free = samples.map((sample) => sample.memAvailableMiB).filter(Number.isFinite);
	add(`the host kept at least ${th.minHostFreeMiB} MiB free`, !free.length || Math.min(...free) >= th.minHostFreeMiB, free.length ? `lowest ${Math.min(...free)} MiB` : "no reading");

	if (report.cleanupFailures) add("cleanup removed every VM", report.cleanupFailures.length === 0, report.cleanupFailures.slice(0, 3).join("; ") || "0 left");

	return { ok: checks.every((check) => check.ok), checks, metrics: metricsOf(report, loaded) };
}

/** The figures the table and the summary line show. */
function metricsOf(report, loaded) {
	const rss = loaded.map((sample) => sample.sumVmmRssMiB);
	const slice = loaded.map((sample) => sample.sliceCurrentMiB).filter(Number.isFinite);
	const slicePeaks = loaded.map((sample) => sample.slicePeakMiB).filter(Number.isFinite);
	const p50 = loaded.map((sample) => sample.p50VmmRssMiB).filter(Number.isFinite);
	const p95 = loaded.map((sample) => sample.p95VmmRssMiB).filter(Number.isFinite);
	const pairs = report.trimPairs ?? [];
	const restart = stats(report.restartLatenciesMs ?? []);
	return {
		vmmRssMiB: rss.length ? { peak: Math.max(...rss), avg: Math.round(mean(rss)), final: rss.at(-1) } : null,
		sliceMiB: slice.length ? { peak: Math.max(...slicePeaks, ...slice), avg: Math.round(mean(slice)), final: slice.at(-1) } : null,
		perVmMiB: { p50: p50.length ? Math.round(median(p50)) : null, p95: p95.length ? Math.max(...p95) : null },
		idleTrim: pairs.length ? { pairs: pairs.length, medianBeforeMiB: round1(median(pairs.map((pair) => pair.before))), medianAfterMiB: round1(median(pairs.map((pair) => pair.after))) } : null,
		restartLatencyMs: restart.n ? { n: restart.n, p50: restart.p50, p95: restart.p95 } : null,
	};
}

/** The human verdict: the figures, one row per check, the verdict. */
export function verdictTable(verdict, extra = {}) {
	const m = verdict.metrics ?? {};
	const mib = (value) => (value === null || value === undefined ? "n/a" : `${value}`);
	const lines = [
		"soak verdict",
		`  VMs admitted ${extra.admitted ?? "?"} of ${extra.requested ?? "?"}, refusals ${extra.refusals ?? "?"}, restarts ${extra.restarts ?? "?"}`,
		m.vmmRssMiB ? `  VMM resident memory, all VMs (MiB): peak ${mib(m.vmmRssMiB.peak)}, avg ${mib(m.vmmRssMiB.avg)}, final ${mib(m.vmmRssMiB.final)}` : "  VMM resident memory: no samples",
		m.sliceMiB ? `  VM slice cgroup (MiB): peak ${mib(m.sliceMiB.peak)}, avg ${mib(m.sliceMiB.avg)}, final ${mib(m.sliceMiB.final)}` : "  VM slice cgroup: not readable here",
		`  memory per resident VM (MiB): p50 ${mib(m.perVmMiB?.p50)}, p95 ${mib(m.perVmMiB?.p95)}`,
		m.restartLatencyMs ? `  restart after a stop (ms): p50 ${m.restartLatencyMs.p50}, p95 ${m.restartLatencyMs.p95} over ${m.restartLatencyMs.n}` : "  restart after a stop: none happened",
		m.idleTrim ? `  idle VM memory before and after a trim (median MiB): ${m.idleTrim.medianBeforeMiB} to ${m.idleTrim.medianAfterMiB} over ${m.idleTrim.pairs} periods` : "  idle VM memory after a trim: too few periods",
		"",
	];
	for (const check of verdict.checks) lines.push(`  ${check.skipped ? "SKIP" : check.ok ? "PASS" : "FAIL"}  ${check.name}${check.detail === undefined ? "" : `  [${check.detail}]`}`);
	lines.push("", `VERDICT: ${verdict.ok ? "PASS" : "FAIL"}`);
	return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// What only the host can tell: a VM's resident memory. (The host-wide figures come from the backend's telemetry.)

/** A VM's VMM resident memory in MiB: through its systemd scope's process list, else the firecracker process naming it. */
export function createHostProbe({ readFile = (path) => readFileSync(path, "utf8"), listProc = () => readdirSync("/proc"), cgroupRoot = "/sys/fs/cgroup" } = {}) {
	const rssOf = (pid) => {
		try {
			if (!readFile(`/proc/${pid}/cmdline`).split("\0")[0].endsWith("firecracker")) return null;
			const match = /^VmRSS:\s+(\d+) kB/m.exec(readFile(`/proc/${pid}/status`));
			return match ? Math.round(Number(match[1]) / 1024) : null;
		} catch {
			return null;
		}
	};
	return {
		async vmRssMiB(id) {
			try {
				const pids = readFile(`${cgroupRoot}/${VM_SLICE}/${vmScopeUnit(id)}/cgroup.procs`).split("\n").filter(Boolean);
				for (const pid of pids) {
					const rss = rssOf(pid);
					if (rss !== null) return rss;
				}
			} catch {
				// no scope: scan the processes below
			}
			for (const pid of listProc().filter((name) => /^\d+$/.test(name))) {
				try {
					const command = readFile(`/proc/${pid}/cmdline`);
					if (command.split("\0")[0].endsWith("firecracker") && command.includes(`/${id}/`)) return rssOf(pid);
				} catch {
					// gone
				}
			}
			return null;
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------
// The run.

const pool = async (items, limit, work) => {
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				await work(items[index], index);
			}
		}),
	);
};

/**
 * Runs the soak against a host agent. `telemetry()` returns the backend's memoryTelemetry() (counts since its last
 * call: this driver is the only caller); `probe.vmRssMiB(id)` a VM's resident memory (null when unknown);
 * `backendEvents()` the backend's structured log entries so far (fc-vm-exit lines). Returns {ok, verdict, report}.
 */
export async function runSoak({
	client,
	telemetry,
	probe,
	backendEvents = () => [],
	options = {},
	out = (line) => console.log(line),
	err = (line) => console.error(line),
	csv = { write() {} },
	secrets = [],
	sleep = sleepReal,
	now = () => performance.now(),
	run = randomBytes(3).toString("hex"),
}) {
	const opts = { ...DEFAULTS, ...options };
	const time = effectiveTimes(opts);
	const spec = SIZES.find((size) => size.name === opts.size) ?? SIZES[1];
	const scrub = scrubber(secrets);
	const emit = (value) => out(scrub(JSON.stringify(value)));
	const ids = Array.from({ length: opts.vms }, (_, index) => `${opts.prefix}-${run}-${String(index + 1).padStart(2, "0")}`);
	const workload = readFileSync(WORKLOAD_PATH);

	const report = {
		samples: [],
		execs: 0,
		execFailures: 0,
		failureSamples: [],
		refusals: 0,
		restarts: 0,
		restartLatenciesMs: [],
		trimPairs: [],
		unexpectedExits: [],
		oomEvents: [],
		finalProbeFailures: [],
		cleanupFailures: null,
		admitted: 0,
		requested: opts.vms,
	};
	const created = new Set();
	const admitted = new Set();
	const totals = { trims: 0, admissionRefusals: 0 };

	const noteFailure = (what, error) => {
		report.execFailures += 1;
		if (report.failureSamples.length < 8) report.failureSamples.push(`${what}: ${String(error?.message ?? error).slice(0, 160)}`);
	};

	/** One call to the host. A refusal because the host is full (503) is backpressure working, not a failure. */
	async function exec(id, command, { timeoutMs = time.execTimeoutMs, what = "exec" } = {}) {
		for (let attempt = 0; ; attempt += 1) {
			try {
				const result = await client.exec(id, { command, timeoutMs });
				report.execs += 1;
				if (result.exitCode !== 0) noteFailure(what, `exit ${result.exitCode} ${Buffer.from(result.stderr ?? "").toString().slice(0, 100)}`);
				return result;
			} catch (error) {
				if (error instanceof HostError && error.status === 503 && attempt < 8) {
					report.refusals += 1;
					await sleep(Math.max(5, time.retryMs / 12));
					continue;
				}
				report.execs += 1;
				noteFailure(what, error);
				return null;
			}
		}
	}

	async function admit(id) {
		created.add(id);
		try {
			await client.create({ id, cpu: spec.cpu, memoryMiB: spec.memoryMiB, diskMiB: spec.diskMiB });
			await client.write(id, "/workspace/acceptance-workload.mjs", workload);
			admitted.add(id);
			report.admitted = admitted.size;
			return true;
		} catch (error) {
			if (error instanceof HostError && error.status === 503) report.refusals += 1;
			else {
				report.execs += 1;
				noteFailure("create", error);
			}
			return false;
		}
	}

	// The run clock starts when phase 0 (the first admissions) is over.
	let t0 = now();
	let deadlineAt = Infinity;
	const stopping = () => now() >= deadlineAt;

	// One VM's life: busy turns and idle periods until the time is up. The plan (kinds, lengths) comes from a per-VM
	// seeded stream, so it does not depend on timing; the gaps between tool calls use their own stream.
	async function life(index, id) {
		const plan = mulberry32(opts.seed * 7919 + index * 104729 + 1);
		const gaps = mulberry32(opts.seed * 15485863 + index * 32452843 + 3);
		const trimNeedMs = DENSITY.idleTrimMs / time.scale + 2 * time.reapMs + time.settleMs;
		while (!stopping()) {
			const kind = pick(plan, BUSY_KINDS);
			const busyMs = range(plan, time.busyMs);
			const idleMs = range(plan, time.idleMs);
			// The first call after an idle period: when the reaper stopped the machine it is a cold start, and it is timed.
			const state = await client.describe(id).catch(() => null);
			const wasStopped = state !== null && state.state !== "running";
			const turnStart = now();
			const ping = await exec(id, busyCommand("ping"), { what: "ping" });
			if (wasStopped && ping && ping.exitCode === 0) {
				report.restarts += 1;
				report.restartLatenciesMs.push(Math.round(now() - turnStart));
			}
			await exec(id, busyCommand(kind), { what: kind });
			// The rest of the turn: light tool calls until its time is used.
			while (now() - turnStart < busyMs && !stopping()) {
				await sleep(range(gaps, time.toolGapMs));
				await exec(id, busyCommand("tool"), { what: "tool" });
			}
			if (stopping()) break;
			// Idle. Resident memory when it begins, and again once the agent's trim must have happened.
			const before = await probe.vmRssMiB(id).catch(() => null);
			await sleep(idleMs);
			if (idleMs >= trimNeedMs && !stopping()) {
				const after = await probe.vmRssMiB(id).catch(() => null);
				if (Number.isFinite(before) && Number.isFinite(after)) report.trimPairs.push({ before, after, idleMs: Math.round(idleMs) });
			}
		}
	}

	// A refused VM retries every minute until the host admits it, then lives like the others.
	async function retryThenLive(index, id) {
		while (!stopping()) {
			await sleep(time.retryMs);
			if (stopping()) return;
			if (await admit(id)) return life(index, id);
		}
	}

	// Phase 0: every VM at once, a few at a time. The ones the host refuses are counted and retried.
	const refused = [];
	await pool(ids, 8, async (id) => {
		if (!(await admit(id))) refused.push(id);
	});
	err(`soak: ${admitted.size} of ${opts.vms} VMs admitted (${refused.length} refused so far); ${opts.minutes} minutes at scale ${time.scale}`);
	t0 = now();
	deadlineAt = t0 + time.runMs;

	// ---- sampler --------------------------------------------------------------------------------------------
	let health = null;
	async function sample() {
		const reading = telemetry();
		health = await client.health().catch(() => health);
		const events = backendEvents();
		const exits = events.filter((event) => event.message === "fc-vm-exit");
		report.unexpectedExits = exits.map((event) => ({ id: event.id, reason: event.reason }));
		report.oomEvents = exits.filter((event) => event.reason === "oom-kill");
		totals.trims += reading.trims ?? 0;
		totals.admissionRefusals += reading.admissionRefusals ?? 0;
		const resident = reading.residentVms ?? 0;
		const row = {
			t: Math.round(((now() - t0) / 1000) * time.scale),
			admitted: admitted.size,
			refusals: report.refusals,
			restarts: report.restarts,
			execs: report.execs,
			execFailures: report.execFailures,
			residentVms: resident,
			resident,
			booting: reading.bootingVms ?? 0,
			stopped: health?.stopped ?? null,
			memAvailableMiB: reading.memAvailableMiB ?? null,
			memTotalMiB: reading.memTotalMiB ?? null,
			sumVmmRssMiB: reading.sumVmmRssMiB ?? null,
			rssPerVmMiB: resident ? Math.round((reading.sumVmmRssMiB ?? 0) / resident) : null,
			p50VmmRssMiB: reading.p50VmmRssMiB ?? null,
			p95VmmRssMiB: reading.p95VmmRssMiB ?? null,
			maxVmmRssMiB: reading.maxVmmRssMiB ?? null,
			sliceCurrentMiB: reading.sliceCurrentMiB ?? null,
			slicePeakMiB: reading.slicePeakMiB ?? null,
			balloonInflatedMiB: reading.balloonInflatedMiB ?? null,
			trimmedVms: reading.trimmedVms ?? null,
			reservedMiB: reading.reservedMiB ?? null,
			pressure: reading.pressure ?? null,
			capacity: health?.capacity ?? null,
			freeSlots: health?.freeSlots ?? null,
			trims: reading.trims ?? 0,
			admissionRefusals: reading.admissionRefusals ?? 0,
			oomKills: reading.oomKills ?? 0,
		};
		report.samples.push(row);
		csv.write(csvRow(row));
		emit({ sample: row });
		const gib = (value) => (Number.isFinite(value) ? `${(value / 1024).toFixed(1)}G` : "n/a");
		err(
			`t=${(row.t / 60).toFixed(1)}m vms ${admitted.size}/${opts.vms} resident ${resident} vmm ${gib(row.sumVmmRssMiB)} (${row.rssPerVmMiB ?? "n/a"} MiB/vm) avail ${gib(row.memAvailableMiB)} slice ${gib(row.sliceCurrentMiB)} balloon ${row.balloonInflatedMiB ?? 0}M trims +${row.trims} refusals ${report.refusals} restarts ${report.restarts} fail ${report.execFailures}/${report.execs} ${row.pressure ?? ""}`,
		);
	}

	csv.write(CSV_COLUMNS.join(","));
	let sampling = false;
	const sampleOnce = async () => {
		if (sampling) return;
		sampling = true;
		try {
			await sample();
		} finally {
			sampling = false;
		}
	};
	await sampleOnce();
	const sampler = setInterval(() => void sampleOnce().catch(() => {}), time.sampleMs);
	sampler.unref?.();

	// ---- the lives ----------------------------------------------------------------------------------------------
	const lives = ids.map((id, index) => (admitted.has(id) ? life(index, id) : retryThenLive(index, id)));
	await Promise.all(lives);
	clearInterval(sampler);
	while (sampling) await sleep(5);
	await sampleOnce();

	// ---- every VM must still answer ----------------------------------------------------------------------------
	await pool([...admitted], 8, async (id) => {
		const state = await client.describe(id).catch(() => ({ state: "unknown" }));
		if (state.state === "missing") return void report.finalProbeFailures.push(`${id}: missing`);
		for (let attempt = 0; attempt < 6; attempt += 1) {
			try {
				const result = await client.exec(id, { command: busyCommand("ping"), timeoutMs: 60_000 });
				if (result.exitCode === 0) return;
				return void report.finalProbeFailures.push(`${id}: exit ${result.exitCode}`);
			} catch (error) {
				if (!(error instanceof HostError && error.status === 503) || attempt === 5) return void report.finalProbeFailures.push(`${id}: ${String(error?.message).slice(0, 80)}`);
				await sleep(Math.max(5, time.retryMs / 12));
			}
		}
	});
	report.unexpectedExits = backendEvents().filter((event) => event.message === "fc-vm-exit").map((event) => ({ id: event.id, reason: event.reason }));
	report.oomEvents = report.unexpectedExits.filter((exit) => exit.reason === "oom-kill");

	// ---- cleanup ------------------------------------------------------------------------------------------------
	if (!opts.keep) {
		const failures = [];
		await pool([...created], 8, async (id) => {
			try {
				await client.remove(id);
			} catch (error) {
				failures.push(`${id}: ${String(error?.message).slice(0, 80)}`);
			}
		});
		await pool([...created], 8, async (id) => {
			const state = await client.describe(id).catch(() => ({ state: "unknown" }));
			if (state.state !== "missing") failures.push(`${id}: still ${state.state}`);
		});
		report.cleanupFailures = failures;
	}

	// Where the creates' time went (the agent's fc-create lines): the burst is the same shape as a real one.
	const creates = backendEvents().filter((event) => event.message === "fc-create");
	const spread = (key) => {
		const values = creates.map((event) => event[key]).filter(Number.isFinite).sort((a, b) => a - b);
		return values.length ? { p50: values[Math.ceil(values.length * 0.5) - 1], p90: values[Math.ceil(values.length * 0.9) - 1], max: values.at(-1) } : null;
	};
	report.createTimes = { n: creates.length, booting: Math.max(0, ...creates.map((event) => event.booting ?? 0)) };
	for (const key of ["mkdirMs", "copyMs", "growMs", "metaMs", "cloneMs", "bootMs", "setupMs", "totalMs", "loopLagMs"]) report.createTimes[key] = spread(key);
	err(`create times: ${JSON.stringify(report.createTimes)}`);

	const verdict = evaluate(report, opts);
	const extra = { admitted: report.admitted, requested: report.requested, refusals: report.refusals, restarts: report.restarts };
	err(`\n${verdictTable(verdict, extra)}`);
	emit({ summary: true, ok: verdict.ok, ...extra, execs: report.execs, execFailures: report.execFailures, failureSamples: report.failureSamples, createTimes: report.createTimes, unexpectedExits: report.unexpectedExits.length, finalProbeFailures: report.finalProbeFailures.length, trims: totals.trims, admissionRefusals: totals.admissionRefusals, checks: verdict.checks, metrics: verdict.metrics });
	return { ok: verdict.ok, verdict, report };
}

// ---------------------------------------------------------------------------------------------------------------
// The agent in this process, with its idle reaper running (acceptance.mjs's builder plus the reaper).

/** startInProcessHost plus the agent's reaper on an interval (the real agent runs it every 30 s). */
export async function startSoakHost({ backend, workspaceOptions = {}, reapMs = 30_000 }) {
	const host = await startInProcessHost({ backend, workspaceOptions });
	const timer = setInterval(() => {
		host.workspaces.reapIdle().catch(() => {});
	}, reapMs);
	timer.unref?.();
	return {
		...host,
		close: async () => {
			clearInterval(timer);
			await host.close();
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------
// Command line.

const USAGE = `Firecracker host soak: many workspaces cycling busy and idle for a while on one host.

  node infra/workspace-host/image/soak.mjs --inproc [flags]       on the host, with its agent stopped (needs root, /dev/kvm, the image)

  --inproc            run the agent in this process (required: the verdict reads its telemetry, its reaper does the stops and trims)
  --vms N             workspaces to run (default ${DEFAULTS.vms}); the host may admit fewer: refused ones retry every minute
  --minutes M         how long the cycling lasts (default ${DEFAULTS.minutes})
  --size S            small or medium (default ${DEFAULTS.size})
  --seed N            seed of the per-VM busy and idle plans (default ${DEFAULTS.seed})
  --csv PATH          the sample CSV (default soak-<run>.csv in the current directory)
  --keep              leave the machines in place
  --time-scale N      divide every duration (and the agent's idle thresholds) by N: rehearsals; leave at 1 on a real host
  --max-exec-failure-rate R, --growth-limit X, --min-host-free-mib MiB    verdict thresholds (defaults ${DEFAULTS.maxExecFailureRate}, ${DEFAULTS.growthLimit}, ${DEFAULTS.minHostFreeMiB})
Output: one JSON line per sample and a summary line on stdout, a rolling line and the verdict table on stderr, a CSV file.
Exit code: 0 PASS, 1 FAIL, 2 usage error.`;

/** Parses the flags (throws an Error whose message says what is wrong). */
export function parseSoakArgs(argv) {
	const { values } = parseArgs({
		args: argv,
		options: {
			inproc: { type: "boolean" },
			vms: { type: "string" },
			minutes: { type: "string" },
			size: { type: "string" },
			seed: { type: "string" },
			csv: { type: "string" },
			keep: { type: "boolean" },
			"time-scale": { type: "string" },
			"max-exec-failure-rate": { type: "string" },
			"growth-limit": { type: "string" },
			"min-host-free-mib": { type: "string" },
			help: { type: "boolean" },
		},
	});
	if (values.help) return { help: true };
	const positive = (name, value, fallback) => {
		if (value === undefined) return fallback;
		const number = Number(value);
		if (!Number.isFinite(number) || number <= 0) throw new Error(`--${name} must be a number above 0 (got "${value}")`);
		return number;
	};
	const size = values.size ?? DEFAULTS.size;
	if (!["small", "medium"].includes(size)) throw new Error(`--size must be small or medium (got "${size}")`);
	if (!values.inproc) throw new Error("--inproc is required: the soak runs the host agent in this process (its reaper and its memory telemetry are what it measures)");
	return {
		inproc: true,
		vms: Math.floor(positive("vms", values.vms, DEFAULTS.vms)),
		minutes: positive("minutes", values.minutes, DEFAULTS.minutes),
		size,
		seed: values.seed === undefined ? DEFAULTS.seed : Number(values.seed),
		timeScale: positive("time-scale", values["time-scale"], 1),
		csv: values.csv,
		keep: Boolean(values.keep),
		maxExecFailureRate: positive("max-exec-failure-rate", values["max-exec-failure-rate"], DEFAULTS.maxExecFailureRate),
		growthLimit: positive("growth-limit", values["growth-limit"], DEFAULTS.growthLimit),
		minHostFreeMiB: positive("min-host-free-mib", values["min-host-free-mib"], DEFAULTS.minHostFreeMiB),
	};
}

export async function main(argv = process.argv.slice(2), env = process.env) {
	let args;
	try {
		args = parseSoakArgs(argv);
	} catch (error) {
		console.error(`${String(error?.message ?? error)}\n\n${USAGE}`);
		return 2;
	}
	if (args.help) {
		console.error(USAGE);
		return 0;
	}
	const { createHostBackend } = await import("../server.mjs");
	const { createFirecrackerBackendFromEnv } = await import("../firecracker.mjs");
	const events = [];
	const capture = (entry) => {
		events.push(entry);
		console.error(JSON.stringify(entry));
	};
	const backend = await createHostBackend({
		env: { ...env, WORKSPACE_HOST_RUNTIME: "firecracker" },
		directory: join(HERE, ".."),
		firecracker: (given) => createFirecrackerBackendFromEnv(given, { log: capture }),
	});
	const host = await startSoakHost({ backend, reapMs: DEFAULTS.reapMs / args.timeScale, workspaceOptions: { density: scaledDensity(DENSITY, args.timeScale) } });
	const run = randomBytes(3).toString("hex");
	const csvPath = args.csv ?? `soak-${run}.csv`;
	writeFileSync(csvPath, "");
	try {
		const client = createHostClient({ url: host.url, signingKey: host.signingKey });
		const { ok } = await runSoak({
			client,
			telemetry: () => backend.memoryTelemetry(),
			probe: createHostProbe(),
			backendEvents: () => events,
			options: args,
			csv: { write: (line) => appendFileSync(csvPath, `${line}\n`) },
			secrets: [host.signingKey],
			run,
		});
		return ok ? 0 : 1;
	} finally {
		await host.close();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main()
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			console.error(String(error?.stack ?? error));
			process.exit(2);
		});
}
