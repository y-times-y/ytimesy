import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isProjectYSquared } from "#/domain/project-y-mode";
import { setChatArchived } from "./archive";
import {
	addSuperAgent,
	listSuperAgents,
	moveSuperAgentRank,
	removeSuperAgent,
	restoreSuperAgent,
	setThreadSuperAgent,
	superAgentWakeTarget,
	updateSuperAgent,
} from "./super-agents";
import {
	ensureYSquaredChat,
	projectsMissingYSquared,
	projectYMode,
	setProjectYMode,
} from "./y-mode";

const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));
vi.mock("./list-change-notes", () => ({
	noteProjectsChanged: () => undefined,
	noteSessionsChanged: () => undefined,
}));

const P = "00000000-0000-4000-8000-000000000001";
const W = "00000000-0000-4000-8000-0000000000aa";
const PRIMARY = "00000000-0000-4000-8000-000000000101";
let db: PGlite;

beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create role anon; create role authenticated;
	create table project(id uuid primary key, user_id text not null, y_enabled boolean not null default true,
	 y_choice text, archived_at timestamptz);
	create table workspace(id uuid primary key, user_id text, project_id uuid unique);
	create table agent_session(id uuid primary key, user_id text, project_id uuid, workspace_id uuid,
	 harness text not null, title text not null, listed_model_id text, status text not null,
	 chat_role text, parent_session_id uuid, archived_at timestamptz, machine_released_at timestamptz, items jsonb not null default '[]',
	 execution_place text not null default 'cloud', device_id uuid, device_folder text,
	 created_at timestamptz not null default now(), updated_at timestamptz not null default now());
	create unique index agent_session_one_cloud_y2 on agent_session(user_id, project_id)
	 where chat_role = 'y2' and archived_at is null and execution_place = 'cloud';
	insert into project values ('${P}','u',true);
	insert into workspace values ('${W}','u','${P}');
	-- An existing project with its one Super agent, made before several were possible.
	insert into agent_session(id,user_id,project_id,workspace_id,harness,title,listed_model_id,status,chat_role)
	 values ('${PRIMARY}','u','${P}','${W}','codex','Y²','gpt-5','ready','y2');`);
	await db.exec(
		readFileSync(
			"supabase/migrations/20261212120000_several_super_agents.sql",
			"utf8",
		).replace(/set local [^;]+;/g, ""),
	);
	holder.query.mockImplementation((text: string, values?: unknown[]) =>
		db.query(text, values),
	);
});

describe("several Super agents (Postgres)", () => {
	it("an existing project's one Super agent is unchanged after the migration: the unnamed primary", async () => {
		expect(await listSuperAgents("u", P)).toEqual([
			{
				id: PRIMARY,
				projectId: P,
				name: null,
				role: null,
				rank: 0,
				askFirst: false,
			},
		]);
		// The primary is still found and never made twice.
		expect(await ensureYSquaredChat("u", P)).toBe(PRIMARY);
		expect((await projectYMode("u", P))?.ySquaredId).toBe(PRIMARY);
	});

	it("adds a second one beside the primary, on its route, with a name and a role", async () => {
		const added = await addSuperAgent("u", P, {
			name: "Scout",
			role: "research",
		});
		expect(added).toMatchObject({ name: "Scout", role: "research", rank: 1 });
		const row = await db.query<{
			chat_role: string;
			harness: string;
			listed_model_id: string;
			workspace_id: string;
		}>(
			"select chat_role,harness,listed_model_id,workspace_id from agent_session where id=$1",
			[added.id],
		);
		expect(row.rows[0]).toEqual({
			chat_role: "y2",
			harness: "codex",
			listed_model_id: "gpt-5",
			workspace_id: W,
		});
		// The primary is still the project's one cloud Super agent id; the added
		// one is a Super agent too (it runs with no machine, as the primary).
		const mode = await projectYMode("u", P);
		expect(mode?.ySquaredId).toBe(PRIMARY);
		expect(isProjectYSquared(mode, added.id)).toBe(true);
		expect((await listSuperAgents("u", P)).map((a) => a.id)).toEqual([
			PRIMARY,
			added.id,
		]);
	});

	it("renames it, changes its role and its ask-first switch; another person's is never touched", async () => {
		const added = await addSuperAgent("u", P, { name: "Scout" });
		await updateSuperAgent("u", {
			id: added.id,
			name: "Finder",
			role: "release notes",
			askFirst: true,
		});
		expect((await listSuperAgents("u", P))[1]).toMatchObject({
			name: "Finder",
			role: "release notes",
			askFirst: true,
		});
		await updateSuperAgent("u", { id: added.id, role: "" });
		expect((await listSuperAgents("u", P))[1]?.role).toBeNull();
		await expect(
			updateSuperAgent("v", { id: added.id, name: "Mine" }),
		).rejects.toThrow();
	});

	it("reorders the added ones; the primary stays first", async () => {
		const a = await addSuperAgent("u", P, { name: "A" });
		const b = await addSuperAgent("u", P, { name: "B" });
		await moveSuperAgentRank("u", { id: b.id, direction: "up" });
		expect((await listSuperAgents("u", P)).map((x) => x.name)).toEqual([
			null,
			"B",
			"A",
		]);
		expect(await moveSuperAgentRank("u", { id: b.id, direction: "up" })).toBe(
			false,
		);
		expect(a.rank).toBe(1);
	});

	it("removes an added one (its chat is archived); the primary cannot be removed", async () => {
		const added = await addSuperAgent("u", P, { name: "Scout" });
		expect(await removeSuperAgent("u", added.id)).toBe(true);
		expect((await listSuperAgents("u", P)).map((a) => a.id)).toEqual([PRIMARY]);
		expect(await removeSuperAgent("u", PRIMARY)).toBe(false);
	});

	it("a thread an added agent started wakes that agent; any other thread wakes the primary's crew", async () => {
		const scout = await addSuperAgent("u", P, { name: "Scout" });
		const thread = "00000000-0000-4000-8000-000000000201";
		await db.query(
			`insert into agent_session(id,user_id,project_id,workspace_id,harness,title,status)
			 values ($1,'u',$2,$3,'codex','Fix login','ready')`,
			[thread, P, W],
		);
		expect(await superAgentWakeTarget("u", thread)).toBeNull();
		await setThreadSuperAgent("u", thread, scout.id);
		expect(await superAgentWakeTarget("u", thread)).toBe(scout.id);
		// The primary's own threads wake the project's crew, as before.
		await setThreadSuperAgent("u", thread, PRIMARY);
		expect(await superAgentWakeTarget("u", thread)).toBeNull();
		// A removed agent's threads go back to the primary.
		await setThreadSuperAgent("u", thread, scout.id);
		await removeSuperAgent("u", scout.id);
		expect(await superAgentWakeTarget("u", thread)).toBeNull();
	});

	describe("archiving a Super agent", () => {
		it("archives the primary: its row leaves the project, history stays, nothing recreates or wakes it", async () => {
			expect(await setChatArchived("u", PRIMARY, true)).toBe(true);
			const mode = await projectYMode("u", P);
			expect(mode?.enabled).toBe(true);
			expect(mode?.ySquaredId).toBeNull();
			expect(await listSuperAgents("u", P)).toEqual([]);
			// The page-load repair and the add-time ensure leave an archived primary alone.
			expect(await projectsMissingYSquared("u")).toEqual([]);
			expect(await ensureYSquaredChat("u", P)).toBeNull();
			const rows = await db.query(
				"select id,archived_at is not null as archived,items from agent_session where chat_role='y2'",
			);
			expect(rows.rows).toHaveLength(1);
			expect(rows.rows[0]).toMatchObject({ id: PRIMARY, archived: true });
			// Its added agents are not touched.
		});

		it("restores the primary in its place", async () => {
			await setChatArchived("u", PRIMARY, true);
			await restoreSuperAgent("u", PRIMARY);
			expect((await projectYMode("u", P))?.ySquaredId).toBe(PRIMARY);
			expect(await ensureYSquaredChat("u", P)).toBe(PRIMARY);
		});

		it("restores an added one and refuses a chat that is not a Super agent", async () => {
			const scout = await addSuperAgent("u", P, { name: "Scout" });
			await setChatArchived("u", scout.id, true);
			expect((await listSuperAgents("u", P)).map((a) => a.id)).toEqual([
				PRIMARY,
			]);
			await restoreSuperAgent("u", scout.id);
			expect((await listSuperAgents("u", P)).map((a) => a.id)).toEqual([
				PRIMARY,
				scout.id,
			]);
			const thread = "00000000-0000-4000-8000-000000000201";
			await db.query(
				`insert into agent_session(id,user_id,project_id,workspace_id,harness,title,status,archived_at)
				 values ($1,'u',$2,$3,'codex','Fix login','ready',now())`,
				[thread, P, W],
			);
			await expect(restoreSuperAgent("u", thread)).rejects.toThrow();
			await expect(restoreSuperAgent("v", scout.id)).rejects.toThrow();
		});

		it("turning Y on again brings the archived primary back, not a second one", async () => {
			await setChatArchived("u", PRIMARY, true);
			await setProjectYMode("u", P, false);
			await setProjectYMode("u", P, true);
			expect((await projectYMode("u", P))?.ySquaredId).toBe(PRIMARY);
			const count = await db.query(
				"select count(*)::int as n from agent_session where chat_role='y2'",
			);
			expect(count.rows[0]).toEqual({ n: 1 });
		});

		it("saving Y on while it already is on does not undo an archive", async () => {
			await setChatArchived("u", PRIMARY, true);
			await setProjectYMode("u", P, true);
			expect((await projectYMode("u", P))?.ySquaredId).toBeNull();
		});

		it("refuses to restore when a live primary already stands (never two)", async () => {
			await setChatArchived("u", PRIMARY, true);
			// An older state: the primary was recreated before the guard.
			await db.query(
				`insert into agent_session(id,user_id,project_id,workspace_id,harness,title,status,chat_role)
				 values ('00000000-0000-4000-8000-000000000102','u',$1,$2,'codex','Y²','ready','y2')`,
				[P, W],
			);
			await expect(restoreSuperAgent("u", PRIMARY)).rejects.toThrow();
		});
	});
});
