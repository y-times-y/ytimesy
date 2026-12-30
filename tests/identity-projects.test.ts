import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listProjects, saveProject } from "../src/server/adapters/projects";
import { requireSameOrigin } from "../src/server/http";
import {
	MIGRATED_DATABASE_TIMEOUT,
	migratedDatabase,
	seedUsers,
} from "./support/migrated-database";

let db: PGlite;
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));
vi.mock("../src/server/config", () => {
	const serverConfig = () => ({ APP_URL: "http://127.0.0.1:3999" });
	return {
		serverConfig,
		databaseConfig: serverConfig,
		vaultConfig: serverConfig,
	};
});
beforeAll(async () => {
	db = await migratedDatabase();
	await seedUsers(db, "alice", "bob");
}, MIGRATED_DATABASE_TIMEOUT);
afterAll(() => db.close());
describe("personal project ownership", () => {
	const repo = {
		installationId: 1,
		repositoryId: 2,
		fullName: "test/repo",
		defaultBranch: "main",
	};
	it("keeps two users on the same repository isolated, including branch updates", async () => {
		const alice = await saveProject("alice", repo, "main");
		const bob = await saveProject("bob", repo, "develop");
		expect(alice.id).not.toBe(bob.id);
		await saveProject("alice", repo, "feature");
		expect(await listProjects("alice")).toMatchObject([
			{ ...alice, branch: "feature" },
		]);
		expect(await listProjects("bob")).toMatchObject([bob]);
		expect(await listProjects("unknown")).toEqual([]);
	});
	it("enables RLS and denies Data API roles access to every new table", async () => {
		const result = await db.query<{ relname: string; relrowsecurity: boolean }>(
			"select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'",
		);
		expect(result.rows.length).toBeGreaterThan(19);
		expect(result.rows.filter((row) => !row.relrowsecurity)).toEqual([]);
		for (const role of ["anon", "authenticated"]) {
			for (const table of ["project", "auth_email_outbox", "product_setting"]) {
				const grants = await db.query<{ allowed: boolean }>(
					"select has_table_privilege($1,$2,'SELECT') as allowed",
					[role, table],
				);
				expect(grants.rows[0].allowed).toBe(false);
			}
		}
	});
	it("rejects unknown owners through the database foreign key", async () => {
		await expect(saveProject("unknown", repo, "main")).rejects.toThrow();
	});
});
describe("mutation origin boundary", () => {
	it.each([undefined, "https://attacker.test", "http://localhost:3001"])(
		"rejects mismatched origin %s",
		(origin) => {
			expect(() =>
				requireSameOrigin(
					new Request("http://127.0.0.1:3999/api/projects", {
						method: "POST",
						headers: {
							...(origin ? { origin } : {}),
							"Content-Type": "application/json",
						},
					}),
				),
			).toThrow();
		},
	);
	it.each(["http://127.0.0.1:3999", "http://localhost:3999"])(
		"accepts trusted origin %s",
		(origin) => {
			expect(() =>
				requireSameOrigin(
					new Request("http://127.0.0.1:3999/api/projects", {
						method: "POST",
						headers: {
							origin,
							"Content-Type": "application/json",
						},
					}),
				),
			).not.toThrow();
		},
	);
});
