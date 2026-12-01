// A throwaway LOCAL Postgres for the load test: Docker postgres:17-alpine with
// CPU and memory limits, the real migrations applied in order into a scratch
// database. The URL is always 127.0.0.1; this file never reads DATABASE_URL.
import { execFile, execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";
import { parseMemory, postgresSettings } from "./settings";

const execFileAsync = promisify(execFile);
const PASSWORD = "loadtest";
const SUPABASE_ROLES = ["anon", "authenticated", "service_role"];

export const docker = (args: string[]) =>
	execFileSync("docker", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 64 * 1024 * 1024,
	}).trim();

export function dockerAvailable() {
	try {
		docker(["info", "--format", "{{.ServerVersion}}"]);
		return true;
	} catch {
		return false;
	}
}

export type LocalPostgres = {
	readonly name: string;
	readonly url: string;
	readonly cpus: number;
	readonly memory: string;
	readonly memoryBytes: number;
	stop(): void;
};

/**
 * Starts (replacing any container of the same name) a Postgres limited to
 * `cpus` and `memory`. Swap is disabled (memory-swap = memory), so memory
 * pressure shows as an OOM kill instead of silent swapping.
 */
export async function startPostgres(options: {
	readonly name?: string;
	readonly port?: number;
	readonly cpus: number;
	readonly memory: string;
	readonly maxConnections?: number;
}): Promise<LocalPostgres> {
	const name = options.name ?? "ytimesy-loadtest-db";
	const port = options.port ?? 55441;
	const memoryBytes = parseMemory(options.memory);
	try {
		docker(["rm", "-f", name]);
	} catch {
		// nothing to replace
	}
	const settings = postgresSettings(memoryBytes, options.maxConnections ?? 60);
	docker([
		"run",
		"-d",
		"--name",
		name,
		"--cpus",
		String(options.cpus),
		"--memory",
		options.memory,
		"--memory-swap",
		options.memory,
		"-e",
		`POSTGRES_PASSWORD=${PASSWORD}`,
		"-p",
		`127.0.0.1:${port}:5432`,
		"postgres:17-alpine",
		...settings.flatMap((setting) => ["-c", setting]),
	]);
	const url = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`;
	for (let attempt = 0; ; attempt++) {
		const client = new pg.Client({ connectionString: url });
		try {
			await client.connect();
			await client.query("select 1");
			await client.end();
			break;
		} catch (error) {
			await client.end().catch(() => {});
			if (attempt > 60) throw error;
			await delay(500);
		}
	}
	return {
		name,
		url,
		cpus: options.cpus,
		memory: options.memory,
		memoryBytes,
		stop: () => {
			try {
				docker(["rm", "-f", name]);
			} catch {
				// already gone
			}
		},
	};
}

/** Creates the scratch database and applies every committed migration in order, as scripts/db-migrate.ts does. */
export async function applyMigrations(
	adminUrl: string,
	root: string,
	database = "loadtest",
) {
	if (!/^[a-z_][a-z0-9_]*$/.test(database))
		throw new Error("Invalid scratch database name.");
	const admin = new pg.Client({ connectionString: adminUrl });
	await admin.connect();
	await admin.query(`drop database if exists ${database} with (force)`);
	await admin.query(`create database ${database}`);
	for (const role of SUPABASE_ROLES)
		await admin.query(
			`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`,
		);
	await admin.end();
	const url = adminUrl.replace(/\/[^/]*$/, `/${database}`);
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	const directory = join(root, "supabase/migrations");
	try {
		const files = readdirSync(directory)
			.filter((entry) => /^\d{14}_.+\.sql$/.test(entry))
			.sort();
		for (const file of files) {
			await client.query("begin");
			try {
				await client.query(readFileSync(join(directory, file), "utf8"));
				await client.query("commit");
			} catch (error) {
				await client.query("rollback");
				throw new Error(`${file} failed: ${(error as Error).message}`);
			}
		}
		return { url, migrations: files.length };
	} finally {
		await client.end();
	}
}

export type ContainerSample = {
	readonly cpuPercent: number;
	readonly memoryBytes: number;
	readonly memoryLimitBytes: number;
};

/** One `docker stats` reading (cpu% is of one core: 200 is two full cores). */
export async function containerStats(
	name: string,
): Promise<ContainerSample | null> {
	try {
		// Asynchronous: a synchronous call would stall the load generator's event loop.
		const { stdout } = await execFileAsync("docker", [
			"stats",
			"--no-stream",
			"--format",
			"{{.CPUPerc}}|{{.MemUsage}}",
			name,
		]);
		const [cpu, memory] = stdout.trim().split("|");
		const [used, limit] = memory.split("/").map((part) => part.trim());
		return {
			cpuPercent: Number.parseFloat(cpu),
			memoryBytes: parseMemory(used.replace("iB", "").replace("B", "")),
			memoryLimitBytes: parseMemory(limit.replace("iB", "").replace("B", "")),
		};
	} catch {
		return null;
	}
}

export function containerOomKilled(name: string) {
	try {
		return (
			docker(["inspect", "-f", "{{.State.OOMKilled}}", name]) === "true" ||
			docker(["inspect", "-f", "{{.State.Running}}", name]) !== "true"
		);
	} catch {
		return true;
	}
}
