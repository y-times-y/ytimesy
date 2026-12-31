// How many power users does a Postgres of size X carry?
//
//   node --import tsx scripts/loadtest/run.ts --users 100 --cpus 2 --memory 1g --minutes 10
//   node --import tsx scripts/loadtest/run.ts --sweep --out docs/loadtest-results-2026-11-30.md
//
// A LOCAL Docker Postgres only (127.0.0.1). It never reads DATABASE_URL and
// never connects to a hosted database. See scripts/loadtest/README.md.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus as hostCpus, platform, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleepFor } from "node:timers/promises";
import pg from "pg";
import {
	type Adapters,
	loadAdapters,
	prime,
	runWorkload,
	type WriteShape,
} from "./driver";
import { createMeteredPool, installAsProcessDatabase } from "./metered-pool";
import {
	type Check,
	DEFAULT_THRESHOLDS,
	evaluate,
	formatMs,
	largest,
	lsnBytes,
	markdownTable,
	mean,
	passed,
	percentile,
	Recorder,
	type RunFacts,
	type Thresholds,
	textTable,
	usersCarried,
	WRITE_KINDS,
	walRate,
} from "./metrics";
import {
	applyMigrations,
	containerLog,
	containerOomKilled,
	containerStats,
	docker,
	dockerAvailable,
	startPostgres,
} from "./postgres";
import { seed } from "./seed";
import { slowestPlans } from "./settings";
import { mulberry32 } from "./workload";

export type Config = {
	readonly users: number;
	readonly cpus: number;
	readonly memory: string;
	readonly minutes: number;
	readonly warmupSeconds: number;
	readonly slots: number;
	readonly shape: WriteShape;
	readonly chatsPerUser: number;
	readonly itemScale: number;
	readonly medianTurnSeconds: number;
	readonly turnHoursPerDay: number;
	readonly peak: number;
	readonly poolMax: number;
	readonly seed: number;
};

export type CellResult = {
	readonly config: Config;
	readonly facts: RunFacts;
	readonly checks: Check[];
	readonly pass: boolean;
	readonly report: string;
	readonly summary: Record<string, string | number>;
};

const DEFAULTS: Config = {
	users: 100,
	cpus: 2,
	memory: "1g",
	minutes: 10,
	warmupSeconds: 30,
	slots: 2,
	shape: "tail",
	chatsPerUser: 8,
	itemScale: 1,
	medianTurnSeconds: 180,
	turnHoursPerDay: 26,
	peak: 1.5,
	poolMax: 12,
	seed: 1,
};

function parseArgs(argv: readonly string[]) {
	const values = new Map<string, string>();
	const flags = new Set<string>();
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (!arg.startsWith("--")) continue;
		const next = argv[index + 1];
		if (next === undefined || next.startsWith("--")) flags.add(arg.slice(2));
		else {
			values.set(arg.slice(2), next);
			index++;
		}
	}
	return { values, flags };
}

const num = (
	values: Map<string, string>,
	name: string,
	fallback: number,
): number => {
	const text = values.get(name);
	if (text === undefined) return fallback;
	const value = Number(text);
	if (!Number.isFinite(value) || value <= 0)
		throw new Error(`--${name} must be a positive number.`);
	return value;
};

async function adminQuery<T extends Record<string, unknown>>(
	client: pg.Client,
	sql: string,
) {
	return (await client.query<T>(sql)).rows;
}

const MB = 1024 * 1024;

/** One cell: a fresh scratch database, seeded, loaded, measured. */
export async function runCell(
	config: Config,
	container: { name: string; url: string; memoryBytes: number },
	thresholds: Thresholds,
	log: (line: string) => void,
	adapters?: Adapters,
): Promise<CellResult> {
	const root = process.cwd();
	const database = "loadtest";
	log(`  applying migrations ...`);
	const { url, migrations } = await applyMigrations(
		container.url,
		root,
		database,
	);
	const adminUrl = url;
	const admin = new pg.Client({ connectionString: adminUrl });
	await admin.connect();
	await admin.query("create extension if not exists pg_stat_statements");
	const rng = mulberry32(config.seed);
	log(`  seeding ${config.users} users x ${config.chatsPerUser} chats ...`);
	const seedStartedAt = Date.now();
	const users = await seed(url, {
		users: config.users,
		chatsPerUser: config.chatsPerUser,
		itemScale: config.itemScale,
		rng,
	});
	const seedSeconds = (Date.now() - seedStartedAt) / 1000;
	const sizeRows = await adminQuery<{ bytes: string }>(
		admin,
		"select pg_database_size(current_database())::text as bytes",
	);
	const databaseBytesSeeded = Number(sizeRows[0].bytes);
	log(
		`  seeded in ${seedSeconds.toFixed(0)} s, database ${(databaseBytesSeeded / MB).toFixed(0)} MB`,
	);

	// A recovery point's messages go to private storage in production (R2).
	// Locally the storage module's own evaluation mode writes them to a temp
	// directory: no network, no cloud.
	const storage = mkdtempSync(join(tmpdir(), "ytimesy-loadtest-"));
	process.env.YTIMESY_EVALUATION_CHECKPOINT_DIR = storage;
	process.env.YTIMESY_HARNESS_EVALUATION_ENABLED = "1";
	process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
	process.env.TOKEN_VAULT_KEY = randomBytes(32).toString("hex");
	process.env.YTIMESY_MODEL_EXECUTION_TARGET =
		config.shape === "tail" ? "durable-object" : "node";
	const ops = new Recorder();
	const statements = new Recorder();
	const metered = createMeteredPool({
		url,
		max: config.poolMax,
		statements,
	});
	installAsProcessDatabase(metered.pool);
	const api = adapters ?? (await loadAdapters());
	const controller = new AbortController();
	const warnings: string[] = [];
	const originalWarn = console.warn;
	const originalInfo = console.info;
	console.info = () => {};
	console.warn = (...args: unknown[]) => {
		if (warnings.length < 5)
			warnings.push(args.map(String).join(" ").slice(0, 200));
	};

	// Samplers. Everything below is read from outside the pooled connections.
	const loopDelay = monitorEventLoopDelay({ resolution: 20 });
	let measuring = false;
	const walPoints: { at: number; bytes: number }[] = [];
	const connectionSamples: number[] = [];
	const cpuSamples: number[] = [];
	const memorySamples: number[] = [];
	const sampler = (async () => {
		while (!controller.signal.aborted) {
			if (measuring) {
				try {
					const [row] = await adminQuery<{ lsn: string; connections: string }>(
						admin,
						`select pg_current_wal_lsn()::text as lsn, (select count(*) from pg_stat_activity where datname='${database}')::text as connections`,
					);
					walPoints.push({ at: Date.now(), bytes: lsnBytes(row.lsn) });
					connectionSamples.push(Number(row.connections));
				} catch {
					// the server may be overloaded; the next tick tries again
				}
			}
			await sleepFor(1000, undefined, { signal: controller.signal }).catch(
				() => {},
			);
		}
	})();
	const dockerSampler = (async () => {
		while (!controller.signal.aborted) {
			const sample = await containerStats(container.name);
			if (sample && measuring) {
				cpuSamples.push(sample.cpuPercent / (config.cpus * 100));
				memorySamples.push(sample.memoryBytes / container.memoryBytes);
			}
			await sleepFor(500, undefined, { signal: controller.signal }).catch(
				() => {},
			);
		}
	})();

	const driverOptions = {
		users,
		slots: config.slots,
		shape: config.shape,
		medianTurnMs: config.medianTurnSeconds * 1000,
		turnHoursPerDay: config.turnHoursPerDay,
		peak: config.peak,
		rng,
		ops,
	};
	await prime(driverOptions, api).catch((error) => {
		warnings.push(`prime failed: ${(error as Error).message}`);
	});
	const workload = runWorkload(driverOptions, api, controller.signal);
	log(
		`  warming up ${config.warmupSeconds} s, then measuring ${config.minutes} min ...`,
	);
	await sleepFor(config.warmupSeconds * 1000);
	ops.reset();
	statements.reset();
	await admin.query("select pg_stat_statements_reset()");
	const walStart = (
		await adminQuery<{ bytes: string; fpi: string }>(
			admin,
			"select wal_bytes::text as bytes, wal_fpi::text as fpi from pg_stat_wal",
		)
	)[0];
	const tablesStart = new Map(
		(
			await adminQuery<{ name: string; vacuums: string; autos: string }>(
				admin,
				"select relname as name, autovacuum_count::text as autos, vacuum_count::text as vacuums from pg_stat_user_tables",
			)
		).map((row) => [row.name, Number(row.autos)]),
	);
	const cpuStart = process.cpuUsage();
	loopDelay.enable();
	const measureStartedAt = Date.now();
	measuring = true;
	await sleepFor(config.minutes * 60_000);
	measuring = false;
	const elapsedSeconds = (Date.now() - measureStartedAt) / 1000;
	const cpuUsed = process.cpuUsage(cpuStart);
	loopDelay.disable();

	// Final database-side facts, read before the load is stopped.
	const walEnd = (
		await adminQuery<{ bytes: string; fpi: string }>(
			admin,
			"select wal_bytes::text as bytes, wal_fpi::text as fpi from pg_stat_wal",
		)
	)[0];
	const tables = await adminQuery<{
		name: string;
		total: string;
		live: string;
		dead: string;
		autos: string;
		hot: string;
		upd: string;
	}>(
		admin,
		`select relname as name, pg_total_relation_size(relid)::text as total, n_live_tup::text as live,
		 n_dead_tup::text as dead, autovacuum_count::text as autos, n_tup_hot_upd::text as hot, n_tup_upd::text as upd
		 from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 6`,
	);
	const topStatements = await adminQuery<{
		query: string;
		calls: string;
		total: string;
		mean: string;
		wal: string;
	}>(
		admin,
		`select left(regexp_replace(query, '\\s+', ' ', 'g'), 90) as query, calls::text, round(total_exec_time)::text as total,
		 round(mean_exec_time::numeric, 2)::text as mean, wal_bytes::text as wal
		 from pg_stat_statements where dbid=(select oid from pg_database where datname='${database}')
		 order by total_exec_time desc limit 6`,
	);
	const dbStat = (
		await adminQuery<{
			hit: string;
			read: string;
			temp: string;
			deadlocks: string;
		}>(
			admin,
			`select blks_hit::text as hit, blks_read::text as read, temp_bytes::text as temp, deadlocks::text as deadlocks
			 from pg_stat_database where datname='${database}'`,
		)
	)[0];
	const databaseBytesEnd = Number(
		(
			await adminQuery<{ bytes: string }>(
				admin,
				"select pg_database_size(current_database())::text as bytes",
			)
		)[0].bytes,
	);
	const oomKilled = containerOomKilled(container.name);

	controller.abort();
	await Promise.allSettled([workload, sampler, dockerSampler]);
	console.warn = originalWarn;
	console.info = originalInfo;
	await metered.pool.end().catch(() => {});
	await admin.end().catch(() => {});
	rmSync(storage, { recursive: true, force: true });

	// Aggregate.
	const writeSummaries = ops
		.kinds()
		.filter((kind) => WRITE_KINDS.has(kind))
		.map((kind) => ({ kind, ...ops.summary(kind) }))
		.filter((entry) => entry.count > 0);
	const worst = writeSummaries
		.filter((entry) => entry.kind !== "finalize")
		.reduce<{ kind: string; ms: number } | null>(
			(best, entry) =>
				!best || entry.p95 > best.ms
					? { kind: entry.kind, ms: entry.p95 }
					: best,
			null,
		);
	const waits = statements.values("wait");
	const loadAvg = cpuUsed.user / 1000 + cpuUsed.system / 1000;
	const generatorShare = loadAvg / (elapsedSeconds * 1000);
	const loopP99 = loopDelay.percentile(99) / 1e6;
	const errors = ops
		.kinds()
		.reduce((sum, kind) => sum + ops.summary(kind).errors, 0);
	const facts: RunFacts = {
		writeP95Worst: worst,
		finalizeP95Ms:
			writeSummaries.find((entry) => entry.kind === "finalize")?.p95 ?? null,
		connectionWaitMaxMs: waits.length ? largest(waits) : 0,
		cpuShareMean: mean(cpuSamples),
		memoryShareMax: memorySamples.length ? largest(memorySamples) : 0,
		oomKilled,
		errors,
		generatorSaturated: generatorShare > 0.9 || loopP99 > 500,
	};
	const checks = evaluate(facts, thresholds);
	const pass = passed(checks, facts);
	const walBytesPerSecond = walRate(walPoints);
	const walStatsBytes = Number(walEnd.bytes) - Number(walStart.bytes);
	const connections = connectionSamples.length ? largest(connectionSamples) : 0;

	const opRows = ops.kinds().map((kind) => {
		const s = ops.summary(kind);
		return [
			kind,
			String(s.count),
			s.perSecond.toFixed(1),
			formatMs(s.p50),
			formatMs(s.p95),
			formatMs(s.p99),
			formatMs(s.max),
			String(s.errors),
		];
	});
	const opHeader = [
		"operation",
		"n",
		"/s",
		"p50 ms",
		"p95 ms",
		"p99 ms",
		"max ms",
		"err",
	];
	const statementRows = statements
		.kinds()
		.filter((kind) => kind.startsWith("stmt:"))
		.map((kind) => ({ kind, s: statements.summary(kind) }))
		.sort((a, b) => b.s.count * b.s.p50 - a.s.count * a.s.p50)
		.slice(0, 10)
		.map(({ kind, s }) => [
			kind.slice(5),
			String(s.count),
			formatMs(s.p50),
			formatMs(s.p95),
			formatMs(s.p99),
		]);
	const waitSummary = statements.summary("wait");
	const autovacuumRuns = tables.reduce(
		(sum, table) =>
			sum + (Number(table.autos) - (tablesStart.get(table.name) ?? 0)),
		0,
	);
	const hitRatio =
		Number(dbStat.hit) / Math.max(1, Number(dbStat.hit) + Number(dbStat.read));
	const lines: string[] = [];
	lines.push(
		`${config.users} users x ${config.slots} slots, ${config.cpus} cpu / ${config.memory}, shape ${config.shape}, ${elapsedSeconds.toFixed(0)} s measured (${migrations} migrations, database ${(databaseBytesSeeded / MB).toFixed(0)} -> ${(databaseBytesEnd / MB).toFixed(0)} MB)`,
	);
	lines.push("", textTable(opHeader, opRows));
	lines.push(
		"",
		"Top statements by total time (client side, includes no pool wait):",
	);
	lines.push(
		textTable(["statement", "n", "p50 ms", "p95 ms", "p99 ms"], statementRows),
	);
	lines.push(
		"",
		`connection wait: n=${waitSummary.count} p50 ${formatMs(waitSummary.p50)} ms, p99 ${formatMs(waitSummary.p99)} ms, max ${formatMs(waitSummary.max)} ms (pool max ${config.poolMax}); server connections peak ${connections}`,
		`WAL: ${(walBytesPerSecond / MB).toFixed(2)} MB/s by LSN (${(walStatsBytes / MB).toFixed(0)} MB, ${Number(walEnd.fpi) - Number(walStart.fpi)} full-page images)`,
		`container CPU: mean ${(mean(cpuSamples) * 100).toFixed(0)}% p95 ${(percentile(cpuSamples, 95) * 100).toFixed(0)}% of the ${config.cpus}-cpu limit; memory peak ${(Math.max(0, ...memorySamples) * 100).toFixed(0)}% of ${config.memory}${oomKilled ? " (OOM KILLED)" : ""}`,
		`buffer cache hit ${(hitRatio * 100).toFixed(1)}%, temp bytes ${dbStat.temp}, deadlocks ${dbStat.deadlocks}, autovacuum runs ${autovacuumRuns}`,
		`load generator: ${(generatorShare * 100).toFixed(0)}% of one core, event loop p99 ${loopP99.toFixed(0)} ms${facts.generatorSaturated ? " (SATURATED: numbers understate the load)" : ""}`,
	);
	lines.push(
		"",
		"Tables (total size, live / dead rows, HOT updates / updates, autovacuums during run):",
		...tables.map(
			(table) =>
				`  ${table.name.padEnd(28)} ${(Number(table.total) / MB).toFixed(0).padStart(6)} MB  live ${table.live}  dead ${table.dead}  hot ${table.hot}/${table.upd}  av ${Number(table.autos) - (tablesStart.get(table.name) ?? 0)}`,
		),
	);
	lines.push(
		"",
		"Heaviest statements server side (pg_stat_statements):",
		...topStatements.map(
			(row) =>
				`  ${row.total.padStart(8)} ms total, ${row.calls.padStart(6)} calls, mean ${row.mean} ms, WAL ${(Number(row.wal) / MB).toFixed(1)} MB  ${row.query}`,
		),
	);
	if (warnings.length)
		lines.push("", "First warnings:", ...warnings.map((w) => `  ${w}`));
	lines.push(
		"",
		...checks.map(
			(check) =>
				`  ${check.pass ? "PASS" : "FAIL"}  ${check.name}: ${check.value} (limit ${check.limit})`,
		),
	);
	lines.push(`RESULT: ${pass ? "PASS" : "FAIL"}`);

	const byKind = (kind: string) => ops.summary(kind);
	return {
		config,
		facts,
		checks,
		pass,
		report: lines.join("\n"),
		summary: {
			users: config.users,
			cpus: config.cpus,
			memory: config.memory,
			shape: config.shape,
			pass: pass ? "PASS" : "FAIL",
			writeP95Ms: worst ? Math.round(worst.ms) : 0,
			writeP95Kind: worst?.kind ?? "-",
			progressP95: byKind("progress").p95,
			checkpointP95: byKind("checkpoint").p95,
			finalizeP95: byKind("finalize").p95,
			viewerStateP95: byKind("viewer.state").p95,
			waitMaxMs: Math.round(facts.connectionWaitMaxMs),
			cpuMean: Math.round(facts.cpuShareMean * 100),
			memoryPeak: Math.round(facts.memoryShareMax * 100),
			walMBs: Number((walBytesPerSecond / MB).toFixed(2)),
			connections,
			errors,
			dbMB: Math.round(databaseBytesEnd / MB),
			generator: facts.generatorSaturated ? "saturated" : "ok",
		},
	};
}

function machineDescription(containerCpus: number, containerMemory: number) {
	const cpu = hostCpus();
	return `${platform()} ${release()}, ${cpu[0]?.model ?? "cpu"} x ${cpu.length}, ${(totalmem() / 1024 ** 3).toFixed(0)} GB RAM; Docker VM ${containerCpus} CPUs / ${(containerMemory / 1024 ** 3).toFixed(1)} GB`;
}

function dockerVm() {
	const [cpus, memory] = docker([
		"info",
		"--format",
		"{{.NCPU}} {{.MemTotal}}",
	]).split(" ");
	return { cpus: Number(cpus), memory: Number(memory) };
}

function configFrom(values: Map<string, string>): Config {
	const shape = values.get("shape") ?? DEFAULTS.shape;
	if (shape !== "tail" && shape !== "whole")
		throw new Error("--shape is tail or whole.");
	return {
		users: num(values, "users", DEFAULTS.users),
		cpus: num(values, "cpus", DEFAULTS.cpus),
		memory: values.get("memory") ?? DEFAULTS.memory,
		minutes: num(values, "minutes", DEFAULTS.minutes),
		warmupSeconds: num(values, "warmup", DEFAULTS.warmupSeconds),
		slots: num(values, "concurrent", DEFAULTS.slots),
		shape,
		chatsPerUser: num(values, "chats", DEFAULTS.chatsPerUser),
		itemScale: num(values, "item-scale", DEFAULTS.itemScale),
		medianTurnSeconds: num(values, "turn-seconds", DEFAULTS.medianTurnSeconds),
		turnHoursPerDay: num(values, "turn-hours", DEFAULTS.turnHoursPerDay),
		peak: num(values, "peak", DEFAULTS.peak),
		poolMax: num(values, "pool", DEFAULTS.poolMax),
		seed: num(values, "seed", DEFAULTS.seed),
	};
}

async function main() {
	const { values, flags } = parseArgs(process.argv.slice(2));
	if (!dockerAvailable()) {
		console.error(
			"Docker is not available. This harness needs a local Docker daemon (postgres:17-alpine). It never connects to a hosted database.",
		);
		process.exit(2);
	}
	const base = configFrom(values);
	const thresholds: Thresholds = {
		...DEFAULT_THRESHOLDS,
		writeP95Ms: num(values, "max-write-p95", DEFAULT_THRESHOLDS.writeP95Ms),
	};
	const log = (line: string) => console.log(line);
	const vm = dockerVm();
	const adapters = await loadAdapters();

	if (!flags.has("sweep")) {
		const container = await startPostgres({
			cpus: base.cpus,
			memory: base.memory,
		});
		try {
			const cell = await runCell(base, container, thresholds, log, adapters);
			console.log(`\n${cell.report}`);
			if (!cell.pass)
				console.log(
					`\nSlowest plans:\n${slowestPlans(containerLog(container.name), 5).join("\n\n")}`,
				);
			process.exitCode = cell.pass ? 0 : 1;
		} finally {
			container.stop();
		}
		return;
	}

	const sizes = (values.get("sizes") ?? "1g/2,4g/2,8g/2")
		.split(",")
		.map((entry) => {
			const [memory, cpus] = entry.split("/");
			return { memory, cpus: Number(cpus) };
		});
	const counts = (values.get("user-counts") ?? "10,25,50,100")
		.split(",")
		.map(Number);
	const out = values.get("out") ?? "docs/loadtest-results.md";
	const earlyStop = !flags.has("no-early-stop");
	const sections: string[] = [];
	const matrix: string[][] = [];
	const carried: string[][] = [];
	const started = new Date();
	for (const size of sizes) {
		console.log(`\n=== ${size.memory} / ${size.cpus} cpu ===`);
		const container = await startPostgres({
			cpus: size.cpus,
			memory: size.memory,
		});
		const cells: { users: number; pass: boolean }[] = [];
		let failedBelow = false;
		try {
			for (const users of counts) {
				if (failedBelow && earlyStop) {
					matrix.push([
						`${size.memory} / ${size.cpus}`,
						String(users),
						"skipped (a smaller count failed)",
						"",
						"",
						"",
						"",
						"",
						"",
						"",
					]);
					continue;
				}
				console.log(`\n--- ${users} users ---`);
				const cell = await runCell(
					{ ...base, users, cpus: size.cpus, memory: size.memory },
					container,
					thresholds,
					log,
					adapters,
				);
				console.log(`\n${cell.report}`);
				cells.push({ users, pass: cell.pass });
				if (!cell.pass) failedBelow = true;
				const s = cell.summary;
				matrix.push([
					`${size.memory} / ${size.cpus}`,
					String(users),
					String(s.pass),
					`${s.writeP95Ms} (${s.writeP95Kind})`,
					String(s.waitMaxMs),
					`${s.cpuMean}%`,
					`${s.memoryPeak}%`,
					`${s.walMBs}`,
					String(s.connections),
					String(s.errors) +
						(s.generator === "saturated" ? ", generator saturated" : ""),
				]);
				sections.push(
					`### ${size.memory} / ${size.cpus} cpu, ${users} users\n\n\`\`\`\n${cell.report}\n\`\`\``,
				);
			}
		} finally {
			container.stop();
		}
		carried.push([
			`${size.memory} / ${size.cpus}`,
			String(usersCarried(cells)),
			cells.length ? "" : "not run",
		]);
	}
	const markdown = [
		`# Load test results (generated ${started.toISOString()})`,
		"",
		`Machine: ${machineDescription(vm.cpus, vm.memory)}.`,
		`Shape: ${base.shape}; ${base.slots} concurrent turns per user; ${base.chatsPerUser} chats per user at item scale ${base.itemScale}; median turn ${base.medianTurnSeconds} s; ${base.minutes} min measured after ${base.warmupSeconds} s warm-up; pool ${base.poolMax}; seed ${base.seed}.`,
		"",
		markdownTable(
			[
				"size (memory / cpu)",
				"users",
				"result",
				"worst write p95 ms (kind)",
				"max conn wait ms",
				"CPU mean",
				"mem peak",
				"WAL MB/s",
				"server conns",
				"errors",
			],
			matrix,
		),
		"",
		"Users carried (largest count that passed with every smaller count passing):",
		"",
		markdownTable(["size", "users carried", "note"], carried),
		"",
		...sections,
		"",
	].join("\n");
	writeFileSync(out, markdown);
	console.log(`\nWrote ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().then(
		() => process.exit(process.exitCode ?? 0),
		(error) => {
			console.error(error);
			process.exit(1);
		},
	);
}
