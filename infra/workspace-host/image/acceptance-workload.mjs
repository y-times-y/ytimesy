#!/usr/bin/env node
// The one workload acceptance.mjs runs inside a VM and, for comparison, natively on the host: the same file,
// the same fixed amount of work, so a wall-time ratio says what the VM costs. It needs only node and what the
// guest image has (npx and npm come with node, gzip with coreutils).
//
//   node acceptance-workload.mjs --dir /workspace/acc-wl --cpus 8 --json
//
// Steps (each timed in seconds): gen (300k lines of synthetic TypeScript), tsc_fetch (npx fetches typescript@5: `npx -p typescript@5 tsc`),
// tsc (type-check the project), npm (install a few public packages), random_write (500 MB of random data),
// gzip (compress it), cpu (a fixed amount of hashing on every vCPU), mem (touch 1 GiB). The last line printed
// with --json is {"workload":"ytimesy-acceptance","cpus":N,"steps":{...},"total":S}.
import { execFileSync } from "node:child_process";
import { createHash, randomFillSync } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

export const ALL_STEPS = ["gen", "tsc_fetch", "tsc", "npm", "random_write", "gzip", "cpu", "mem"];
export const PACKAGES = ["lodash", "zod", "dayjs", "semver"];
const MIB = 1024 * 1024;

if (!isMainThread && workerData?.job === "hash") {
	// One CPU worker: a chain of SHA-256 over 1 KiB, a fixed number of rounds.
	const pad = Buffer.alloc(992, workerData.seed);
	let digest = Buffer.alloc(32, workerData.seed);
	for (let round = 0; round < workerData.iterations; round += 1) digest = createHash("sha256").update(digest).update(pad).digest();
	parentPort.postMessage(digest[0]);
}

/** A synthetic TypeScript project of about `lines` lines in `files` modules, each importing its neighbour. */
export function generateProject(dir, { lines, files }) {
	const source = join(dir, "proj", "src");
	rmSync(join(dir, "proj"), { recursive: true, force: true });
	mkdirSync(source, { recursive: true });
	const perFile = Math.max(4, Math.floor(lines / files));
	for (let file = 0; file < files; file += 1) {
		const out = [];
		if (file > 0) out.push(`import { f${file - 1}_0 } from "./m${file - 1}";`);
		out.push(`export const seed${file} = ${file};`);
		for (let line = 0; line < perFile - 2; line += 1) {
			out.push(
				line === 0 && file > 0
					? `export function f${file}_0(a: number, b: string): number { return f${file - 1}_0(a, b) + b.length; }`
					: `export function f${file}_${line}(a: number, b: string): number { return a * ${line + 1} + b.length + seed${file}; }`,
			);
		}
		writeFileSync(join(source, `m${file}.ts`), `${out.join("\n")}\n`);
	}
	writeFileSync(
		join(dir, "proj", "tsconfig.json"),
		JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "ES2022", moduleResolution: "Bundler", skipLibCheck: true, types: [] }, include: ["src"] }),
	);
	return join(dir, "proj");
}

function randomFile(path, megabytes) {
	const chunk = Buffer.allocUnsafe(MIB);
	const descriptor = openSync(path, "w");
	try {
		for (let written = 0; written < megabytes; written += 1) {
			randomFillSync(chunk);
			writeSync(descriptor, chunk);
		}
	} finally {
		closeSync(descriptor);
	}
}

function hashOnAllCpus(cpus, iterations) {
	return Promise.all(
		Array.from({ length: cpus }, (_, index) =>
			new Promise((resolve, reject) => {
				const worker = new Worker(new URL(import.meta.url), { workerData: { job: "hash", iterations, seed: index + 1 } });
				worker.once("message", resolve);
				worker.once("error", reject);
			}),
		),
	);
}

function touchMemory(megabytes) {
	const buffer = Buffer.alloc(megabytes * MIB);
	let sum = 0;
	for (let offset = 0; offset < buffer.length; offset += 4096) buffer[offset] = (offset >> 12) & 0xff;
	for (let offset = 0; offset < buffer.length; offset += 4096) sum += buffer[offset];
	return sum;
}

/** Runs the chosen steps; `run(step, work)` times each one. Returns {cpus, steps, total} in seconds. */
export async function runWorkload({ dir, lines = 300_000, files = 600, randomMb = 500, cpus = availableParallelism(), cpuIterations = 1_500_000, memMb = 1024, steps = ALL_STEPS, log = () => {} }) {
	mkdirSync(dir, { recursive: true });
	const environment = { ...process.env, npm_config_cache: join(dir, ".npm-cache"), npm_config_update_notifier: "false" };
	const timings = {};
	const started = performance.now();
	const timed = async (step, work) => {
		if (!steps.includes(step)) return;
		const at = performance.now();
		await work();
		timings[step] = Number(((performance.now() - at) / 1000).toFixed(3));
		log(`${step} ${timings[step]}s`);
	};
	let project = join(dir, "proj");
	await timed("gen", () => void (project = generateProject(dir, { lines, files })));
	await timed("tsc_fetch", () => void execFileSync("npx", ["--yes", "-p", "typescript@5", "tsc", "--version"], { cwd: dir, env: environment, stdio: "pipe" }));
	await timed("tsc", () => void execFileSync("npx", ["--yes", "-p", "typescript@5", "tsc", "--noEmit", "-p", project], { cwd: dir, env: environment, stdio: "pipe", maxBuffer: 64 * MIB }));
	await timed("npm", () => {
		const target = join(dir, "npm");
		rmSync(target, { recursive: true, force: true });
		mkdirSync(target, { recursive: true });
		writeFileSync(join(target, "package.json"), JSON.stringify({ name: "acceptance", private: true }));
		execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error", ...PACKAGES], { cwd: target, env: environment, stdio: "pipe" });
	});
	const random = join(dir, "random.bin");
	await timed("random_write", () => randomFile(random, randomMb));
	await timed("gzip", () => void execFileSync("gzip", ["-f", random], { stdio: "pipe" }));
	await timed("cpu", () => hashOnAllCpus(cpus, cpuIterations));
	await timed("mem", () => void touchMemory(memMb));
	rmSync(join(dir, "random.bin.gz"), { force: true });
	rmSync(random, { force: true });
	return { cpus, steps: timings, total: Number(((performance.now() - started) / 1000).toFixed(3)) };
}

/** The workload's result line out of a command's stdout (the last JSON line it printed), or null. */
export function parseWorkloadOutput(stdout) {
	for (const line of String(stdout).split("\n").reverse()) {
		if (!line.startsWith('{"workload"')) continue;
		try {
			return JSON.parse(line);
		} catch {
			return null;
		}
	}
	return null;
}

async function main() {
	const { values } = parseArgs({
		options: {
			dir: { type: "string" },
			lines: { type: "string" },
			files: { type: "string" },
			"random-mb": { type: "string" },
			cpus: { type: "string" },
			"cpu-iterations": { type: "string" },
			"mem-mb": { type: "string" },
			steps: { type: "string" },
			json: { type: "boolean" },
		},
	});
	if (!values.dir) throw new Error("--dir is required");
	const number = (value, fallback) => (value === undefined ? fallback : Number(value));
	const result = await runWorkload({
		dir: values.dir,
		lines: number(values.lines, 300_000),
		files: number(values.files, 600),
		randomMb: number(values["random-mb"], 500),
		cpus: number(values.cpus, availableParallelism()),
		cpuIterations: number(values["cpu-iterations"], 1_500_000),
		memMb: number(values["mem-mb"], 1024),
		steps: values.steps ? values.steps.split(",") : ALL_STEPS,
		log: values.json ? () => {} : (line) => console.error(line),
	});
	console.log(JSON.stringify({ workload: "ytimesy-acceptance", ...result }));
}

if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		console.error(String(error?.stderr ?? error?.message ?? error));
		process.exit(1);
	});
}
