import { expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
vi.mock("./database", () => ({ database: () => ({ query }) }));

it("reads the cluster's cumulative log counter as a number", async () => {
	query.mockResolvedValueOnce({ rows: [{ wal_bytes: "309000000000" }] });
	const { readWalCounter } = await import("./write-pressure-live");
	expect(await readWalCounter()).toBe(309_000_000_000);
	expect(String(query.mock.calls[0][0])).toContain("pg_stat_wal");
});

it("fails loudly on an empty answer so the sampler keeps its last reading", async () => {
	query.mockResolvedValueOnce({ rows: [] });
	const { readWalCounter } = await import("./write-pressure-live");
	await expect(readWalCounter()).rejects.toThrow("no counter");
});
