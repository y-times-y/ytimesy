import type { PoolConfig } from "pg";
import { afterEach, expect, it, vi } from "vitest";

const pools = vi.hoisted(() => ({
	created: 0,
	options: {} as PoolConfig,
	sent: [] as unknown[][],
}));
vi.mock("pg", () => ({
	Pool: class {
		on = vi.fn();
		end = vi.fn(async () => {});
		query = vi.fn(async (_sql: string, values?: unknown[]) => {
			pools.sent.push(values ?? []);
			return { rows: [] };
		});
		constructor(options: PoolConfig) {
			pools.created += 1;
			pools.options = options;
		}
	},
}));
vi.mock("../config", () => {
	const serverConfig = () => ({
		DATABASE_URL: "postgres://test",
		DATABASE_POOL_MAX: 2,
	});
	return {
		serverConfig,
		databaseConfig: serverConfig,
		vaultConfig: serverConfig,
	};
});
afterEach(() => {
	delete (globalThis as { ytimesyDatabasePool?: unknown }).ytimesyDatabasePool;
	vi.resetModules();
	pools.created = 0;
});

it("bounds connections and wait times and handles idle client failures", async () => {
	const pool = (await import("./database")).database();
	expect(pools.options).toMatchObject({
		max: 2,
		connectionTimeoutMillis: 10000,
		idleTimeoutMillis: 30000,
		maxLifetimeSeconds: 300,
		application_name: "ytimesy",
	});
	expect(pool.on).toHaveBeenCalledWith("error", expect.any(Function));
});

it("closes the shared pool before allowing a fresh one", async () => {
	const { database, closeDatabase } = await import("./database");
	const first = database();
	await closeDatabase();
	expect(first.end).toHaveBeenCalledOnce();
	expect(database()).not.toBe(first);
});

it("reuses the process pool after a server module reload", async () => {
	const first = (await import("./database")).database();
	vi.resetModules();
	const second = (await import("./database")).database();
	expect(second).toBe(first);
	expect(pools.created).toBe(1);
});

it("keeps concurrent invocation pools separate from the process pool", async () => {
	const { database } = await import("./database");
	const { withDatabaseScope } = await import("./database-scope");
	const processPool = database();
	let firstPool: ReturnType<typeof database> | undefined;
	let secondPool: ReturnType<typeof database> | undefined;
	await Promise.all([
		withDatabaseScope("postgres://first", async () => {
			firstPool = database();
			await Promise.resolve();
			expect(database()).toBe(firstPool);
		}),
		withDatabaseScope("postgres://second", async () => {
			secondPool = database();
			await Promise.resolve();
			expect(database()).toBe(secondPool);
		}),
	]);
	expect(firstPool).not.toBe(secondPool);
	expect(firstPool).not.toBe(processPool);
	expect(secondPool).not.toBe(processPool);
	expect(firstPool?.end).toHaveBeenCalledOnce();
	expect(secondPool?.end).toHaveBeenCalledOnce();
	expect(database()).toBe(processPool);
});

it("closes an invocation pool even when its operation fails", async () => {
	const { database } = await import("./database");
	const { withDatabaseScope } = await import("./database-scope");
	let pool: ReturnType<typeof database> | undefined;
	await expect(
		withDatabaseScope("postgres://first", async () => {
			pool = database();
			throw new Error("operation failed");
		}),
	).rejects.toThrow("operation failed");
	expect(pool?.end).toHaveBeenCalledOnce();
});

it("reads a CA whose line breaks arrived as backslash-n (systemd keeps them literal in an EnvironmentFile)", async () => {
	const pem =
		"-----BEGIN CERTIFICATE-----\nAAAA\nBBBB\n-----END CERTIFICATE-----";
	vi.stubEnv("DATABASE_SSL_CA", pem.replace(/\n/g, "\\n"));
	try {
		(await import("./database")).database();
		expect(pools.options.ssl).toMatchObject({
			ca: pem,
			rejectUnauthorized: true,
		});
	} finally {
		vi.unstubAllEnvs();
	}
});

it("removes a NUL from a statement's parameters before it is sent", async () => {
	const { database } = await import("./database");
	const pool = database();
	await pool.query("select $1::jsonb", [
		JSON.stringify({ a: String.fromCharCode(0) }),
	]);
	expect(pools.sent.at(-1)).toEqual([JSON.stringify({ a: "\ufffd" })]);
	expect(database()).toBe(pool);
});
