// The acceptance driver, proven offline: the real HTTP agent (server.mjs, signatures and all) on the Firecracker
// backend over the fake host world (firecracker-world.mjs), with a fake guest that answers the driver's commands.
// Each behaviour knob breaks one thing a real host could get wrong, and the driver must notice.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createFirecrackerBackend } from "../firecracker.mjs";
import { backendOptions, createWorld } from "../firecracker-world.mjs";
import { SIZES, createHostClient, inprocRuntimeSettings, runAcceptance, scrubber, signedHeaders, startInProcessHost, stats, summaryTable, HostError } from "./acceptance.mjs";
import { parseWorkloadOutput } from "./acceptance-workload.mjs";
import { CHECKOUT_SCRIPT } from "../workspace-common.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const MIB = 1024 * 1024;
const argvCommand = (request) => (request.argv?.[0] === "bash" && request.argv?.[3] === "workspace-exec" ? request.argv[4] : null);
const text = (stdout, extra = {}) => ({ stdout: Buffer.from(stdout), ...extra });

/** A fake guest: answers what the driver asks, from per-disk state that a disk copy carries to the fork. */
function fakeGuest(world, behavior) {
	let nextIp = 2;
	const rootfsOf = (vm) => vm.config?.drives?.[0]?.path_on_host;
	const meta = (vm) => (world.fs.entries.get(rootfsOf(vm)).meta ??= {});
	world.guestExec = (request, _io, vm) => {
		const command = argvCommand(request);
		if (command === null) return undefined;
		vm.ip ??= `10.200.${nextIp++}.2`;
		const tag = /^# acc:(\S+)(?: (\S+) (\S+))?/.exec(command);
		if (!tag) return undefined;
		const [, name, host, port] = tag;
		const config = vm.config["machine-config"];
		switch (name) {
			case "size": {
				const disk = world.fs.entries.get(rootfsOf(vm)).size / MIB;
				return text(
					[`nproc=${behavior.nproc ?? config.vcpu_count}`, `memMiB=${config.mem_size_mib - 120}`, `diskMiB=${Math.floor(disk * 0.96)}`, "user=agent", "--- free -m", "--- df -h /workspace"].join("\n"),
				);
			}
			case "bigfile":
				meta(vm).bigSha = "a".repeat(64);
				return text(`sha=${meta(vm).bigSha}`);
			case "sha":
				return text(`sha=${behavior.badFork && rootfsOf(vm).includes("-forked") ? "b".repeat(64) : (meta(vm).bigSha ?? "")}`);
			case "checkout":
				return text(`true\nhead=${"c".repeat(40)}\nfiles=3`);
			case "netinfo":
				return text(`ip=${vm.ip}\ngw=${vm.ip.replace(/\.2$/, ".1")}`);
			case "listen":
				vm.listening = true;
				return text("started");
			case "tcp":
				if (host === "127.0.0.1") return text(vm.listening ? "OPEN" : "CLOSED");
				if (host.startsWith("169.254")) return text(behavior.metadataLeak ? "OPEN" : "CLOSED");
				if (host.endsWith(".1")) return text(behavior.hostLeak ? "OPEN" : "CLOSED");
				return text(behavior.vmToVmLeak ? "OPEN" : "CLOSED");
			case "egress":
				return behavior.noEgress ? { exitCode: 7, stderr: Buffer.from("curl: (7) failed to connect") } : text("http=200");
			case "metadata":
				return text(behavior.metadataLeak ? "http=200" : "http=000");
			case "workload": {
				const cpus = Number(/--cpus (\d+)/.exec(command)[1]);
				const runs = (meta(vm).workloadRuns = (meta(vm).workloadRuns ?? 0) + 1);
				const factor = (behavior.vmSlowdown ?? 1.1) * (runs === 1 ? (behavior.vmColdFactor ?? 1) : 1);
				const steps = { gen: 1 * factor, random_write: 2 * factor, gzip: 3 * factor, cpu: 4 * factor, mem: 1 * factor };
				return text(`step output\n${JSON.stringify({ workload: "ytimesy-acceptance", cpus, steps, total: Object.values(steps).reduce((a, b) => a + b, 0) })}\n`);
			}
			case "marker-write":
				meta(vm).marker = true;
				vm.processAlive = true;
				return text("pid=4242");
			case "marker-check":
				return text(`${meta(vm).marker ? "kept\n" : ""}process=${vm.processAlive ? "alive" : "gone"}`);
			default:
				return undefined;
		}
	};
	world.onPty = (session) => {
		let size = { cols: session.request.cols, rows: session.request.rows };
		session.resize = (cols, rows) => {
			if (!behavior.resizeIgnored) size = { cols, rows };
		};
		session.write = async (chunk) => {
			const input = Buffer.from(chunk).toString();
			if (input.includes("PTY_$((6*7))")) session.emit("stdout", Buffer.from("PTY_42\r\n"));
			if (input.includes("stty size")) session.emit("stdout", Buffer.from(`${size.rows} ${size.cols}\r\n`));
			if (input.startsWith("exit")) session.emit("exit", { exitCode: 0 });
		};
	};
}

const probe = (behavior = {}) => ({
	cpus: () => 8,
	privateIp: () => "10.0.1.5",
	sample: () => ({ availableMiB: behavior.lowMemory ? 100 : 40_000, totalMiB: 63_000, firecrackers: 4, rssTotalMiB: 720, rssAvgMiB: 180, cpuBusyPercent: 55 }),
	runNative: async ({ args }) => {
		const runs = (behavior.nativeRuns = (behavior.nativeRuns ?? 0) + 1);
		const factor = runs === 1 ? (behavior.nativeColdFactor ?? 1) : 1;
		const steps = { gen: 1 * factor, random_write: 2 * factor, gzip: 3 * factor, cpu: 4 * factor, mem: 1 * factor };
		const total = Object.values(steps).reduce((a, b) => a + b, 0);
		return { stdout: `${JSON.stringify({ workload: "ytimesy-acceptance", cpus: Number(args[args.indexOf("--cpus") + 1]), steps, total })}\n`, stderr: "", exitCode: 0, seconds: total };
	},
});

async function withHost(behavior, work, { workspaceOptions = {} } = {}) {
	const world = createWorld();
	fakeGuest(world, behavior);
	const backend = createFirecrackerBackend(backendOptions(world));
	const host = await startInProcessHost({ backend, workspaceOptions: { memoryAvailableMiB: () => 60_000, diskFreeMiB: () => 900_000, capacity: 200, ...workspaceOptions } });
	try {
		return await work({ host, world, backend, client: createHostClient({ url: host.url, signingKey: host.signingKey }) });
	} finally {
		await host.close();
	}
}

const quick = { execCount: 12, concurrency: 6, vms: 4, sampleMs: 5, terminalTimeoutMs: 800, workloadSteps: ["gen", "random_write", "gzip", "cpu", "mem"], phases: undefined };
const drive = async (env, behavior = {}, options = {}, { withProbe = true, hooks = true } = {}) => {
	const lines = [];
	const outcome = await runAcceptance({ client: env.client, options: { ...quick, ...options }, probe: withProbe ? probe(behavior) : null, hooks: hooks ? env.host.hooks : null, out: (line) => lines.push(line), secrets: [env.host.signingKey] });
	return { ...outcome, lines };
};
const failedChecks = (outcome, phase) => outcome.results.find((result) => result.phase === phase).checks.filter((item) => !item.ok).map((item) => item.name);

describe("the driver against a healthy fake host", () => {
	it("passes every phase, prints one JSON line each, leaks no secret, and cleans up after itself", async () => {
		await withHost({}, async (env) => {
			const outcome = await drive(env);
			assert.deepEqual(outcome.results.filter((result) => !result.ok).map((result) => [result.phase, failedChecks(outcome, result.phase)]), []);
			assert.equal(outcome.ok, true);
			assert.deepEqual(outcome.results.map((result) => result.phase), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
			assert.equal(outcome.lines.length, 11);
			for (const line of outcome.lines) assert.equal(JSON.parse(line).ok, true);
			assert.ok(!outcome.lines.join("\n").includes(env.host.signingKey), "the signing key never appears");
			assert.deepEqual(await env.backend.listIds(), [], "every machine it made is gone");
			assert.deepEqual(await env.backend.templates(), [], "and its template");
		});
	});

	it("measures what it says: sizes, exec percentiles, a fork and a template, a native ratio, density, lifecycle timings", async () => {
		await withHost({}, async (env) => {
			const outcome = await drive(env);
			const by = (phase) => outcome.results.find((result) => result.phase === phase).data;
			assert.deepEqual(by(2).sizes.map((row) => [row.size, row.nproc]), SIZES.map((size) => [size.name, size.cpu]));
			assert.equal(by(3).sequentialMs.n, 12);
			assert.ok(by(3).sequentialMs.p99 >= by(3).sequentialMs.p50);
			assert.equal(by(3).concurrentMs.n, 6);
			assert.ok(by(6).forkMs >= 0 && by(6).snapshotMs >= 0 && by(6).createFromTemplateToFirstExecMs >= 0);
			assert.equal(by(8).totalRatio, 1.1);
			assert.equal(by(8).size, "ultra");
			assert.equal(by(9).admitted, 4);
			assert.equal(by(9).host.maxRssAvgMiB, 180);
			assert.ok(by(9).slowdown.p50 > 0);
			assert.ok(by(10).pauseMs >= 0 && by(10).resumeMs >= 0 && by(10).coldStartToFirstExecMs >= 0);
			assert.equal(by(1).runtime, "firecracker");
		});
	});

	it("runs only the phases asked for, plus the cleanup of what they made", async () => {
		await withHost({}, async (env) => {
			const outcome = await drive(env, {}, { phases: [1, 3] });
			assert.deepEqual(outcome.results.map((result) => result.phase), [1, 3, 11]);
			assert.deepEqual(await env.backend.listIds(), []);
		});
	});

	it("leaves everything in place with --keep, and a second run's cleanup removes it", async () => {
		await withHost({}, async (env) => {
			const outcome = await drive(env, {}, { phases: [3], keep: true });
			assert.deepEqual(outcome.results.map((result) => result.phase), [3]);
			assert.deepEqual(await env.backend.listIds(), [...outcome.ctx.created]);
			await outcome.ctx.client.remove([...outcome.ctx.created][0]);
			assert.deepEqual(await env.backend.listIds(), []);
		});
	});

	it("skips the native comparison and the stop/start check when it has no host probe or hooks, and says so", async () => {
		await withHost({}, async (env) => {
			const outcome = await drive(env, {}, { phases: [8, 10] }, { withProbe: false, hooks: false });
			assert.equal(outcome.ok, true);
			const notes = outcome.results.flatMap((result) => result.checks.map((item) => item.detail)).filter((detail) => /skipped/.test(String(detail)));
			assert.equal(notes.length, 2);
		});
	});
});

describe("the driver notices what a bad host gets wrong", () => {
	it("a runtime that is not Firecracker", async () => {
		await withHost({}, async (env) => {
			const outcome = await drive(env, {}, { phases: [1], expectRuntime: "docker" });
			assert.equal(outcome.ok, false);
			assert.deepEqual(failedChecks(outcome, 1), ["runtime is docker"]);
		});
	});

	it("a VM that does not have the vCPUs it was asked for", async () => {
		await withHost({ nproc: 1 }, async (env) => {
			const outcome = await drive(env, { nproc: 1 }, { phases: [2] });
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome, 2).some((name) => /vCPU/.test(name)));
		});
	});

	it("a fork whose data differs from its parent", async () => {
		await withHost({ badFork: true }, async (env) => {
			const outcome = await drive(env, { badFork: true }, { phases: [6] });
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome, 6).includes("the fork has the file, byte for byte"));
		});
	});

	it("a VM that can reach the instance metadata address, another VM, or the host", async () => {
		for (const [behavior, expected] of [
			[{ metadataLeak: true }, /metadata/],
			[{ vmToVmLeak: true }, /cannot reach B/],
			[{ hostLeak: true }, /gateway|private address/],
		]) {
			await withHost(behavior, async (env) => {
				const outcome = await drive(env, behavior, { phases: [7] });
				assert.equal(outcome.ok, false, JSON.stringify(behavior));
				assert.ok(failedChecks(outcome, 7).some((name) => expected.test(name)), `${JSON.stringify(behavior)} -> ${failedChecks(outcome, 7)}`);
			});
		}
	});

	it("a host with no egress", async () => {
		await withHost({ noEgress: true }, async (env) => {
			const outcome = await drive(env, { noEgress: true }, { phases: [7] });
			assert.ok(failedChecks(outcome, 7).some((name) => /egress/.test(name)));
		});
	});

	it("a terminal whose resize never arrives", async () => {
		await withHost({ resizeIgnored: true }, async (env) => {
			const outcome = await drive(env, { resizeIgnored: true }, { phases: [4] });
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome, 4).includes("terminal flow"));
		});
	});

	it("a VM slower than native by more than the allowed ratio", async () => {
		await withHost({ vmSlowdown: 2 }, async (env) => {
			const outcome = await drive(env, { vmSlowdown: 2 }, { phases: [8], maxRatio: 1.25 });
			assert.equal(outcome.ok, false);
			assert.ok(failedChecks(outcome, 8).some((name) => /VM\/native/.test(name)));
		});
	});

	it("a host that runs out of memory under the density test, and one that admits fewer machines than asked", async () => {
		await withHost({ lowMemory: true }, async (env) => {
			const outcome = await drive(env, { lowMemory: true }, { phases: [9] });
			assert.ok(failedChecks(outcome, 9).some((name) => /kept/.test(name)));
		});
		await withHost({}, async (env) => {
			const outcome = await drive(env, {}, { phases: [9], vms: 4 });
			assert.equal(outcome.ok, true);
		}, { workspaceOptions: { capacity: 200 } });
		await withHost({}, async (env) => {
			const outcome = await drive(env, {}, { phases: [9], vms: 5 });
			assert.ok(failedChecks(outcome, 9).some((name) => /admitted/.test(name)));
		}, { workspaceOptions: { capacity: 2 } });
	});

	it("an error in a phase fails that phase and the run, and the cleanup still runs", async () => {
		await withHost({}, async (env) => {
			const real = env.client.exec;
			env.client.exec = async (id, request) => {
				if (/acc:size/.test(request.command)) throw new HostError("exec", 502, "tunnel");
				return real(id, request);
			};
			const outcome = await drive(env, {}, { phases: [2] });
			assert.equal(outcome.ok, false);
			assert.deepEqual(outcome.results.map((result) => result.phase), [2, 11]);
			assert.equal(outcome.results[1].ok, true);
			assert.deepEqual(await env.backend.listIds(), []);
		});
	});

	it("skips the checkout, naming the token to set, when the repository needs authentication", async () => {
		await withHost({}, async (env) => {
			const original = env.world.guestExec;
			env.world.guestExec = (request, io, vm) => (request.argv?.[2] === CHECKOUT_SCRIPT ? { exitCode: 128, stderr: Buffer.from("fatal: Authentication failed for 'https://github.com/x/y.git/'") } : original(request, io, vm));
			const outcome = await drive(env, {}, { phases: [5], checkoutUrl: "https://github.com/x/y.git" });
			assert.equal(outcome.ok, true);
			assert.match(outcome.results[0].skipped, /CHECKOUT_TOKEN/);
		});
	});
});

describe("the command line", () => {
	const cli = (env, args) => run("node", [join(HERE, "acceptance.mjs"), ...args], { env: { PATH: process.env.PATH, HOST_URL: env.host.url, HOST_SIGNING_KEY: env.host.signingKey } }).then(
		(done) => ({ code: 0, ...done }),
		(failed) => ({ code: failed.code, stdout: failed.stdout, stderr: failed.stderr }),
	);

	it("takes HOST_URL and HOST_SIGNING_KEY, prints JSON lines to stdout and a table to stderr, and exits 0 on success", async () => {
		await withHost({}, async (env) => {
			const done = await cli(env, ["--phases", "1,2"]);
			assert.equal(done.code, 0, done.stderr);
			const lines = done.stdout.trim().split("\n").map((line) => JSON.parse(line));
			assert.deepEqual(lines.map((line) => line.phase), [1, 2, 11, "summary"]);
			assert.equal(lines.at(-1).ok, true);
			assert.match(done.stderr, /health\s+PASS/);
			assert.match(done.stderr, /all assertions passed/);
			assert.ok(!done.stdout.includes(env.host.signingKey) && !done.stderr.includes(env.host.signingKey));
		});
	});

	it("exits non-zero when an assertion fails, and names it", async () => {
		await withHost({}, async (env) => {
			const done = await cli(env, ["--phases", "1", "--expect-runtime", "docker"]);
			assert.equal(done.code, 1);
			assert.match(done.stderr, /FAIL phase 1 \(health\): runtime is docker/);
		});
	});

	it("exits 2 with usage when it has no host to talk to", async () => {
		const done = await run("node", [join(HERE, "acceptance.mjs"), "--phases", "1"], { env: { PATH: process.env.PATH } }).catch((failed) => failed);
		assert.equal(done.code, 2);
		assert.match(done.stderr, /HOST_URL and HOST_SIGNING_KEY/);
	});
});

describe("the pieces", () => {
	it("signs requests the way the agent checks them", async () => {
		await withHost({}, async (env) => {
			assert.equal((await env.client.health()).runtime, "firecracker");
			const stranger = await startInProcessHost({ backend: env.backend });
			try {
				const wrong = createHostClient({ url: env.host.url, signingKey: stranger.signingKey });
				await assert.rejects(wrong.health(), (error) => error instanceof HostError && error.status === 403);
			} finally {
				await stranger.close();
			}
		});
		const headers = signedHeaders({ signingKey: (await import("node:crypto")).generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), method: "GET", target: "/health", body: "", now: 1_000_000_000_000 });
		assert.match(headers["x-ytimesy-delivery-expires"], /^\d{13}$/);
		assert.match(headers["x-ytimesy-runner-nonce"], /^[0-9a-f]{32}$/);
		assert.match(headers["x-ytimesy-runner-signature-ed25519"], /^[A-Za-z0-9_-]{86}$/);
	});

	it("keeps its machine sizes in step with src/domain/machine-size.ts", () => {
		const source = readFileSync(join(HERE, "../../../src/domain/machine-size.ts"), "utf8");
		const disk = Number(/defaultDiskMib:\s*([\d_]+)/.exec(readFileSync(join(HERE, "../../../src/domain/platform-limits.ts"), "utf8"))[1].replaceAll("_", ""));
		const parsed = [...source.matchAll(/id: "([^"]+)",\s*name: "([^"]+)",\s*cpu: (\d+),\s*memory: (\d+),\s*storage: ([\w.]+),/g)].map((match) => ({
			name: match[2].toLowerCase(),
			cpu: Number(match[3]),
			memoryMiB: Number(match[4]),
			diskMiB: /^\d+$/.test(match[5]) ? Number(match[5]) : disk,
		}));
		assert.deepEqual(SIZES, parsed);
	});

	it("keeps the secrets out of what it prints", () => {
		const scrub = scrubber(["super-secret-key-material", "short"]);
		assert.equal(scrub('{"a":"super-secret-key-material","b":"short"}'), '{"a":"[redacted]","b":"short"}');
	});

	it("computes percentiles and a readable summary", () => {
		assert.deepEqual(stats([5, 1, 3, 2, 4]), { n: 5, min: 1, p50: 3, p95: 5, p99: 5, max: 5, mean: 3 });
		const table = summaryTable([
			{ phase: 1, name: "health", ok: true, ms: 12, headline: "firecracker", checks: [] },
			{ phase: 7, name: "network", ok: false, ms: 3400, headline: "1/2 checks", checks: [{ name: "A cannot reach B", ok: false, detail: "10.200.3.2" }] },
			{ phase: 5, name: "checkout", ok: true, skipped: "needs a token", ms: 5, headline: "needs a token", checks: [] },
		]);
		assert.match(table, /health\s+PASS/);
		assert.match(table, /network\s+FAIL/);
		assert.match(table, /checkout\s+SKIP/);
		assert.match(table, /FAIL phase 7 \(network\): A cannot reach B \[10\.200\.3\.2\]/);
	});

	it("runs the workload for real, small, and parses its result line", () => {
		const dir = mkdtempSync(join(tmpdir(), "acc-workload-"));
		try {
			const out = execFileSync("node", [join(HERE, "acceptance-workload.mjs"), "--dir", dir, "--lines", "2000", "--files", "20", "--random-mb", "2", "--cpus", "2", "--cpu-iterations", "20000", "--mem-mb", "16", "--steps", "gen,random_write,gzip,cpu,mem", "--json"], { encoding: "utf8" });
			const result = parseWorkloadOutput(`noise\n${out}`);
			assert.equal(result.workload, "ytimesy-acceptance");
			assert.equal(result.cpus, 2);
			assert.deepEqual(Object.keys(result.steps), ["gen", "random_write", "gzip", "cpu", "mem"]);
			assert.ok(result.total >= 0);
			assert.equal(parseWorkloadOutput("no json here"), null);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("phase 8 with --bench-repeat", () => {
	it("runs the VM and the native workload alternately N times, and separates the first (cold) run from the warm ones", async () => {
		const behavior = { vmSlowdown: 1.1, vmColdFactor: 2 };
		await withHost(behavior, async (env) => {
			const outcome = await drive(env, behavior, { phases: [8], benchRepeat: 3 });
			const data = outcome.results.find((result) => result.phase === 8).data;
			assert.equal(data.repeat, 3);
			assert.equal(data.runs.vm.length, 3);
			assert.equal(data.runs.native.length, 3);
			assert.ok(data.runs.vm[0] > data.runs.vm[1], "the first VM run is the cold one");
			assert.equal(data.firstRatio, 2.2);
			assert.equal(data.bestVm, data.runs.vm[1]);
			assert.equal(data.bestNative, 11);
			assert.equal(data.totalRatio, 1.1, "the steady ratio is the best VM run over the best native run");
			assert.deepEqual(Object.keys(data.warmStepRatios), ["gen", "random_write", "gzip", "cpu", "mem"]);
			assert.ok(Object.values(data.warmStepRatios).every((ratio) => ratio === 1.1));
			assert.equal(outcome.ok, true);
		});
	});

	it("judges the threshold on the steady ratio, so a cold first run alone does not fail it", async () => {
		const behavior = { vmSlowdown: 1.1, vmColdFactor: 3 };
		await withHost(behavior, async (env) => {
			const single = await drive(env, behavior, { phases: [8], benchRepeat: 1, maxRatio: 1.25 });
			assert.equal(single.ok, false, "one cold run breaches the limit");
		});
		const again = { vmSlowdown: 1.1, vmColdFactor: 3 };
		await withHost(again, async (env) => {
			const repeated = await drive(env, again, { phases: [8], benchRepeat: 2, maxRatio: 1.25 });
			assert.equal(repeated.ok, true, "the warm run is within the limit");
		});
	});

	it("keeps one run exactly as before when the repeat is 1 or absent", async () => {
		await withHost({}, async (env) => {
			const data = (await drive(env, {}, { phases: [8] })).results.find((result) => result.phase === 8).data;
			assert.equal(data.totalRatio, 1.1);
			assert.equal(data.runs, undefined);
		});
	});
});

describe("--runtime: the same benchmark on the Docker backend, for a like-for-like comparison", () => {
	it("defaults to Firecracker, and on docker expects gVisor's runsc unless told otherwise", () => {
		assert.deepEqual(inprocRuntimeSettings(undefined, undefined), { runtime: "firecracker", expectRuntime: undefined });
		assert.deepEqual(inprocRuntimeSettings("docker", undefined), { runtime: "docker", expectRuntime: "runsc" });
		assert.deepEqual(inprocRuntimeSettings("docker", "runc"), { runtime: "docker", expectRuntime: "runc" });
		assert.deepEqual(inprocRuntimeSettings("firecracker", "firecracker"), { runtime: "firecracker", expectRuntime: "firecracker" });
	});
	it("refuses another runtime", () => {
		assert.throws(() => inprocRuntimeSettings("lxc", undefined), /--runtime/);
	});
});
