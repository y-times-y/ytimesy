// Packing benchmark for one workspace host: how many real workspaces fit, and
// how fast they start, pause, resume, fork and checkpoint. Runs the agent's
// server in-process against the local Docker (gVisor when installed) and
// prints one "BENCH {json}" line per measurement, so a host can report through
// its console log (docs/workspace-capacity-design.md, the one-week spike).
//
//   node infra/workspace-host/bench.mjs [workspaces=16] [repo=https://github.com/expressjs/express] [ref=master]
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runnerSignedMaterial } from "../claude-runner-box/server.mjs";
import { createWorkspaceHostServer } from "./server.mjs";
import { createWorkspaces, detectRuntime, dockerCli, ensureBaseImage } from "./workspaces.mjs";

const COUNT = Number(process.argv[2] ?? 16);
const REPO = process.argv[3] ?? "https://github.com/expressjs/express";
const REF = process.argv[4] ?? "master";
/** The nominal shape we price: 2 vCPU / 8 GiB (docs/workspace-capacity-design.md section 3). */
const SHAPE = { cpu: 2, memoryMiB: 8192, diskMiB: 16384 };
const INSTALL_CONCURRENCY = 4;
/** A dev server like the ones agents leave running: keeps a Node process and its heap alive. */
const DEV_SERVER =
	"nohup node -e \"const h=require('http');const a=[];for(let i=0;i<2e5;i++)a.push({i,s:'x'.repeat(64)});h.createServer((q,s)=>s.end('ok '+a.length)).listen(3000)\" >/tmp/dev.log 2>&1 &";

const report = (name, value) => console.log(`BENCH ${JSON.stringify({ name, ...value })}`);

function hostMemoryMiB() {
	const info = Object.fromEntries(
		readFileSync("/proc/meminfo", "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [key, rest] = line.split(":");
				return [key, Number.parseInt(rest, 10) / 1024];
			}),
	);
	return { totalMiB: Math.round(info.MemTotal), availableMiB: Math.round(info.MemAvailable) };
}

function cpuIdleShare(sampleMs) {
	const read = () => readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/).slice(1).map(Number);
	const first = read();
	return new Promise((resolve) =>
		setTimeout(() => {
			const second = read();
			const delta = second.map((value, index) => value - first[index]);
			const total = delta.reduce((a, b) => a + b, 0);
			resolve(total ? (delta[3] + (delta[4] ?? 0)) / total : 0);
		}, sampleMs),
	);
}

async function pool(items, size, run) {
	const results = [];
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(size, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				results[index] = await run(items[index], index);
			}
		}),
	);
	return results;
}

const percentile = (values, p) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
};

async function main() {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const runtime = await detectRuntime(dockerCli);
	const imageStarted = performance.now();
	const image = await ensureBaseImage(dockerCli, { directory: dirname(fileURLToPath(import.meta.url)) });
	report("host", {
		runtime,
		vcpus: cpus().length,
		memoryGiB: Math.round(totalmem() / 2 ** 30),
		baseImageMs: Math.round(performance.now() - imageStarted),
		baseImageBuilt: image.built,
		...hostMemoryMiB(),
	});
	const workspaces = createWorkspaces({ runtime, capacity: COUNT + 2 });
	const server = createWorkspaceHostServer({
		publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
		workspaces,
		log: { info() {}, warn() {}, error: console.error },
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const base = `http://127.0.0.1:${server.address().port}`;
	const call = async (method, target, input) => {
		const body = input === undefined ? "" : JSON.stringify(input);
		const expires = String(Date.now() + 300_000);
		const nonce = randomBytes(16).toString("hex");
		const signature = sign(null, Buffer.from(runnerSignedMaterial(method, target, expires, nonce, body)), privateKey).toString("base64url");
		const response = await fetch(base + target, {
			method,
			body: method === "GET" ? undefined : body,
			headers: {
				"content-type": "application/json",
				"x-ytimesy-delivery-expires": expires,
				"x-ytimesy-runner-nonce": nonce,
				"x-ytimesy-runner-signature-ed25519": signature,
			},
		});
		return { status: response.status, json: await response.json() };
	};
	const timed = async (run) => {
		const started = performance.now();
		const result = await run();
		return { ms: Math.round(performance.now() - started), result };
	};
	const exec = (id, command, timeoutMs = 600_000) => call("POST", `/v1/workspaces/${id}/exec`, { command, timeoutMs });
	const suffix = randomBytes(3).toString("hex");
	const ids = Array.from({ length: COUNT }, (_, index) => `bench-${suffix}-${index}`);
	const forkId = `bench-${suffix}-fork`;
	const before = hostMemoryMiB();

	try {
		// 1. Create every workspace from the repo, a few at a time.
		const created = await pool(ids, INSTALL_CONCURRENCY, async (id) =>
			timed(() => call("POST", "/v1/workspaces", { id, ...SHAPE, checkout: { url: REPO, ref: REF } })),
		);
		const createMs = created.map((entry) => entry.ms);
		report("create", { count: COUNT, failed: created.filter((entry) => entry.result.status !== 201).length, p50Ms: percentile(createMs, 0.5), p95Ms: percentile(createMs, 0.95) });

		// 2. Install dependencies in each (the realistic disk and memory footprint).
		const installs = await pool(ids, INSTALL_CONCURRENCY, async (id) => timed(() => exec(id, "npm install --no-audit --no-fund --loglevel=error >/tmp/install.log 2>&1; echo $?")));
		const installMs = installs.map((entry) => entry.ms);
		report("install", { failed: installs.filter((entry) => entry.result.json.stdout?.trim() !== "0").length, p50Ms: percentile(installMs, 0.5), p95Ms: percentile(installMs, 0.95) });

		// 3. Leave a dev server running in each, then measure what they hold at rest.
		await pool(ids, 8, (id) => exec(id, DEV_SERVER, 30_000));
		await new Promise((resolve) => setTimeout(resolve, 15_000));
		const atRest = hostMemoryMiB();
		const idle = await cpuIdleShare(10_000);
		report("at-rest", {
			workspaces: COUNT,
			usedByWorkspacesMiB: before.availableMiB - atRest.availableMiB,
			perWorkspaceMiB: Math.round((before.availableMiB - atRest.availableMiB) / COUNT),
			availableMiB: atRest.availableMiB,
			cpuIdleShare: Number(idle.toFixed(3)),
		});

		// 4. A tool call on an idle workspace, and a full test run under load.
		const execLatency = [];
		for (const id of ids.slice(0, 8)) execLatency.push((await timed(() => exec(id, "git status --short | wc -l", 30_000))).ms);
		report("exec", { p50Ms: percentile(execLatency, 0.5), p95Ms: percentile(execLatency, 0.95) });
		const testOne = await timed(() => exec(ids[0], "npm test >/tmp/test.log 2>&1; echo $?"));
		const parallel = Math.min(8, COUNT);
		const testMany = await timed(() => pool(ids.slice(0, parallel), parallel, (id) => exec(id, "npm test >/tmp/test.log 2>&1; echo $?")));
		report("tests", { singleMs: testOne.ms, parallel, parallelWallMs: testMany.ms, slowdown: Number((testMany.ms / Math.max(1, testOne.ms)).toFixed(2)) });

		// 5. Pause everything, resume each, and run a command on a paused one.
		await pool(ids, 8, (id) => call("POST", `/v1/workspaces/${id}/pause`));
		const paused = hostMemoryMiB();
		const resumes = [];
		for (const id of ids) resumes.push((await timed(() => call("POST", `/v1/workspaces/${id}/resume`))).ms);
		await call("POST", `/v1/workspaces/${ids[1]}/pause`);
		const execOnPaused = await timed(() => exec(ids[1], "curl -s localhost:3000 || echo down", 30_000));
		report("pause-resume", {
			pausedAvailableMiB: paused.availableMiB,
			resumeP50Ms: percentile(resumes, 0.5),
			resumeP95Ms: percentile(resumes, 0.95),
			execOnPausedMs: execOnPaused.ms,
			devServerAfterResume: execOnPaused.result.json.stdout?.trim().slice(0, 40),
		});

		// 6. Fork a workspace with its dependencies, and checkpoint one to a hidden ref.
		const fork = await timed(() => call("POST", `/v1/workspaces/${ids[0]}/fork`, { newId: forkId }));
		await exec(ids[0], "git init -q --bare /tmp/remote.git && echo bench > bench-change.txt");
		const checkpoint = await timed(() => call("POST", `/v1/workspaces/${ids[0]}/checkpoint`, { remote: "file:///tmp/remote.git", ref: "refs/ytimesy/wip/bench" }));
		report("fork-checkpoint", { forkMs: fork.ms, forkStatus: fork.result.status, checkpointMs: checkpoint.ms, checkpoint: checkpoint.result.json });
	} finally {
		await pool([forkId, ...ids], 8, (id) => call("DELETE", `/v1/workspaces/${id}`).catch(() => null));
		server.close();
		report("done", hostMemoryMiB());
	}
}

main().catch((error) => {
	report("error", { message: String(error?.stack ?? error).slice(0, 2000) });
	process.exitCode = 1;
});
