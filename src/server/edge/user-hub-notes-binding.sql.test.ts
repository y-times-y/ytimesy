import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { crewHubDb, pgliteDatabase } from "../adapters/crew-hub-test-db";

const world = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../adapters/database", () => ({ database: () => world.database }));
vi.mock("../adapters/database-scope", () => ({
	scopedDatabase: () => ({}),
	withDatabaseScope: (_url: string, run: () => unknown) => run(),
}));
vi.mock("./y-squared-crew-service", () => ({ crewClientFor: () => ({}) }));

import { noteUserHub } from "../adapters/user-hub-notes";
import { readHub } from "../adapters/user-hub-store";
import { registerUserHubNotes } from "./user-hub-notes-binding";

let db: PGlite;
beforeAll(async () => {
	db = await crewHubDb();
}, 60_000);
const reads: string[] = [];
beforeEach(() => {
	world.database = pgliteDatabase(db);
	reads.length = 0;
	process.env.YTIMESY_USER_HUB_USERS = "*";
});
afterEach(() => {
	delete process.env.YTIMESY_USER_HUB_USERS;
	expect(reads).toEqual([]);
});

it("a note from the edge lands in the user's hub rows and touches no hub object", async () => {
	const env = new Proxy(
		{ HYPERDRIVE: { connectionString: "postgres://test" } },
		{
			get(target, key) {
				if (key === "USER_HUBS" || key === "Y_SQUARED_CREWS") {
					reads.push(String(key));
					throw new Error(`${String(key)} must not be used`);
				}
				return (target as Record<string | symbol, unknown>)[key];
			},
		},
	);
	registerUserHubNotes(env as never);
	noteUserHub("note-user", ["sessions:p1", "projects"]);
	await vi.waitFor(async () => {
		expect(Object.keys((await readHub("note-user")).signals).sort()).toEqual([
			"projects",
			"sessions:p1",
		]);
	});
});
