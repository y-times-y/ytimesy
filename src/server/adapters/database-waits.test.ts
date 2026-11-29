import { expect, it, vi } from "vitest";
import { watchDatabaseWaits } from "./database-waits";

function fakePool(delays: { query?: number; connect?: number }) {
	const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
	return {
		totalCount: 2,
		idleCount: 0,
		waitingCount: 1,
		query: vi.fn(async (_sql: string, _values?: unknown[]) => {
			await wait(delays.query);
			return { rows: [] };
		}),
		connect: vi.fn(async () => {
			await wait(delays.connect);
			return {
				query: async (_sql: string) => {
					await wait(delays.query);
					return { rows: [] };
				},
				release: () => {},
			};
		}),
	};
}

it("logs a query or a checkout that waited more than 100 ms: its shape, the time and the pool, never its values", async () => {
	const lines: string[] = [];
	const pool = fakePool({ query: 130, connect: 120 });
	watchDatabaseWaits(pool as never, "interactive", (line) => lines.push(line));
	await pool.query("select 1 from agent_session where id=$1", ["secret-id"]);
	const client = await pool.connect();
	await client.query("begin");
	expect(lines).toHaveLength(3);
	const [query, checkout, held] = lines.map((line) =>
		JSON.parse(line.slice(line.indexOf("{"))),
	);
	expect(query).toMatchObject({
		kind: "query",
		pool: "interactive",
		waiting: 1,
	});
	expect(query.ms).toBeGreaterThanOrEqual(100);
	expect(query.query).toMatch(/select 1 from agent_session/);
	expect(checkout).toMatchObject({ kind: "connect", pool: "interactive" });
	expect(held.kind).toBe("query");
	expect(lines.join("")).not.toContain("secret-id");
});

it("stays quiet under 100 ms, and caps its lines so a flood cannot flood the logs", async () => {
	const quiet: string[] = [];
	const fast = fakePool({});
	watchDatabaseWaits(fast as never, "background", (line) => quiet.push(line));
	await fast.query("select 1");
	expect(quiet).toEqual([]);
	const lines: string[] = [];
	const slow = fakePool({ query: 101 });
	watchDatabaseWaits(
		slow as never,
		"background",
		(line) => lines.push(line),
		() => 120_000,
	);
	await Promise.all(Array.from({ length: 40 }, () => slow.query("select 2")));
	expect(lines.length).toBe(20);
	expect(lines.at(-1)).toMatch(/suppressed/);
});
