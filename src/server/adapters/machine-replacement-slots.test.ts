import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("./database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));

import {
	acquireReplacementSlot,
	releaseReplacementSlot,
} from "./machine-replacement-slots";

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		"create table machine_replacement_slot(slot int primary key check (slot >= 1), holder text not null, expires_at timestamptz not null)",
	);
});
beforeEach(async () => {
	await db.exec("delete from machine_replacement_slot");
});

it("never grants more slots than the limit, even when five ask at once", async () => {
	const got = await Promise.all(
		["a", "b", "c", "d", "e"].map((h) => acquireReplacementSlot(h, 2)),
	);
	expect(got.filter((slot) => slot !== null)).toHaveLength(2);
	expect(new Set(got.filter((slot) => slot !== null)).size).toBe(2);
});

it("frees a slot on release and takes over an expired one", async () => {
	expect(await acquireReplacementSlot("a", 1)).toBe(1);
	expect(await acquireReplacementSlot("b", 1)).toBeNull();
	await releaseReplacementSlot(1, "a");
	expect(await acquireReplacementSlot("b", 1)).toBe(1);
	await db.exec(
		"update machine_replacement_slot set expires_at = now() - interval '1 second'",
	);
	expect(await acquireReplacementSlot("c", 1)).toBe(1);
});

it("only the holder can release", async () => {
	await acquireReplacementSlot("a", 1);
	await releaseReplacementSlot(1, "someone-else");
	expect(await acquireReplacementSlot("b", 1)).toBeNull();
});
