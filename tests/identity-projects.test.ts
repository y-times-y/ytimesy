import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listProjects, saveProject } from "../src/server/adapters/projects";
import { requireSameOrigin } from "../src/server/http";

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
	db = new PGlite();
	await db.exec("create role anon; create role authenticated;");
	for (const file of [
		"20260913010000_enable_automatic_rls.sql",
		"20260913193000_identity_and_projects.sql",
		"20260913221500_workspaces_jobs_agent_accounts.sql",
		"20260913234500_auth_email_outbox.sql",
		"20260914010000_auth_email_reset_password.sql",
		"20260915053000_agent_sessions_and_snapshots.sql",
		"20260915060000_agent_session_parent.sql",
		"20260915083000_product_setting.sql",
		"20260915103000_agent_session_listed_model.sql",
		"20260915110000_agent_session_turn_status.sql",
		"20260920010000_agent_account_per_provider.sql",
		"20260921230000_agent_task_lifecycle.sql",
		"20260921231000_agent_task_events.sql",
		"20260927210000_project_environments.sql",
		"20261004020000_project_machine_size.sql",
		"20261029200000_archive.sql",
		"20261112120000_y_mode.sql",
		"20261124150000_y_default_on.sql",
		"20261205000000_local_folder_project.sql",
	])
		await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
	// Where a chat runs, from 20261121200000_local_devices.sql (which also needs the turn tables).
	await db.exec(
		"alter table agent_session add column execution_place text not null default 'cloud'",
	);
	await db.exec(
		await readFile(
			"supabase/migrations/20261212120000_several_super_agents.sql",
			"utf8",
		),
	);
	await db.exec(
		`insert into auth_user(id,name,email,"emailVerified") values('alice','Alice','alice@example.test',true),('bob','Bob','bob@example.test',true)`,
	);
});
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
		// What the list adds to a saved project: its machine size, and Y² on by
		// default with no Super agent chat yet.
		const listed = {
			machineSize: "large",
			yEnabled: true,
			ySquaredId: null,
			superAgents: null,
			ySquaredIds: [],
			ySquaredArchived: false,
		};
		expect(await listProjects("alice")).toEqual([
			{ ...alice, ...listed, branch: "feature" },
		]);
		expect(await listProjects("bob")).toEqual([{ ...bob, ...listed }]);
		expect(await listProjects("unknown")).toEqual([]);
	});
	it("enables RLS and denies Data API roles access to every new table", async () => {
		const result = await db.query<{ relname: string; relrowsecurity: boolean }>(
			"select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'",
		);
		// 19, and user_y_setting and y_wake_day (20261124150000_y_default_on.sql).
		expect(result.rows).toHaveLength(21);
		expect(result.rows.every((row) => row.relrowsecurity)).toBe(true);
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
