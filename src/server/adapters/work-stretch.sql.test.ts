import { randomUUID } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
	MIGRATED_DATABASE_TIMEOUT,
	migratedDatabase,
	seedProject,
	seedUsers,
} from "../../../tests/support/migrated-database";
import { listSidebarAgentSessions } from "./agent-sessions";

/**
 * How long a thread has been working, across its wake-ups
 * (agent_session.work_started_at). The rule is the trigger's, in
 * supabase/migrations/20261231200000_work_started_at.sql; every write of
 * turn_status or waiting_on goes through it, whatever code made it.
 */
const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));

const user = "stretch-user";
let db: PGlite;
let project: { id: string; workspaceId: string };
beforeAll(async () => {
	db = await migratedDatabase();
	await seedUsers(db, user);
	project = await seedProject(db, user);
	holder.query.mockImplementation((sql: string, values: unknown[]) =>
		db.query(sql, values),
	);
}, MIGRATED_DATABASE_TIMEOUT);
afterAll(() => db.close());

let thread: string;
beforeEach(async () => {
	thread = await session("Thread");
});

async function session(title: string, parent: string | null = null) {
	const id = randomUUID();
	await db.query(
		`insert into agent_session(id,user_id,project_id,workspace_id,harness,title,parent_session_id,status)
		 values($1,$2,$3,$4,'api',$5,$6,'ready')`,
		[id, user, project.id, project.workspaceId, title, parent],
	);
	return id;
}
const status = (id: string, to: string) =>
	db.query("update agent_session set turn_status=$2 where id=$1", [id, to]);
const start = (id = thread) => status(id, "running");
const end = (id = thread, as = "completed") => status(id, as);
/** The stretch as if it began `minutes` ago, so a new one is told apart. */
const age = (minutes: number) =>
	db.query(
		"update agent_session set work_started_at=now()-make_interval(mins=>$2) where id=$1",
		[thread, minutes],
	);
async function minutes() {
	const { rows } = await db.query<{ m: number | null }>(
		"select round(extract(epoch from now()-work_started_at)/60)::int as m from agent_session where id=$1",
		[thread],
	);
	return rows[0]?.m ?? null;
}
async function report(child: string) {
	const id = randomUUID();
	await db.query(
		`insert into agent_task_event(id,user_id,parent_session_id,child_session_id,event_type,dedupe_key,payload)
		 values($1,$2,$3,$4,'completed',gen_random_uuid()::text,'{}')`,
		[id, user, thread, child],
	);
	return () =>
		db.query("update agent_task_event set status='delivered' where id=$1", [
			id,
		]);
}
async function command(background: Record<string, unknown>) {
	await db.query("select agent_session_append_rows($1,$2::jsonb)", [
		thread,
		JSON.stringify([{ kind: "dynamicToolCall", id: randomUUID(), background }]),
	]);
}
const commandEnds = () =>
	db.query(
		`update agent_session_item set item=jsonb_set(jsonb_set(item,'{background,exitCode}','0'),'{background,endedAt}',to_jsonb(floor(extract(epoch from now())*1000)))
		 where session_id=$1 and item->'background' is not null`,
		[thread],
	);

it("starts with the turn and ends with it when nothing is left to do", async () => {
	expect(await minutes()).toBeNull();
	await start();
	expect(await minutes()).toBe(0);
	await age(30);
	await end();
	expect(await minutes()).toBeNull();
	await start();
	expect(await minutes()).toBe(0);
});

it("goes on while a subagent runs and through the wake its report makes, twice", async () => {
	const child = await session("Helper", thread);
	await start();
	await age(40);
	for (let wake = 0; wake < 2; wake++) {
		await start(child);
		await end();
		expect(await minutes(), "the subagent still runs").toBe(40);
		await end(child);
		const delivered = await report(child);
		await start();
		await delivered();
		expect(await minutes(), "woken by the report").toBe(40);
	}
	await end();
	expect(await minutes()).toBeNull();
});

it("goes on while a subagent's own subagent runs, never for a side chat", async () => {
	const child = await session("Helper", thread);
	const grandchild = await session("Helper's helper", child);
	await start();
	await age(10);
	await start(grandchild);
	await end();
	expect(await minutes()).toBe(10);
	await end(grandchild);
	const side = await session("Side chat", thread);
	await db.query(
		`update agent_session set agent_budget='{"sideChat":true}' where id=$1`,
		[side],
	);
	await start();
	await start(side);
	await end();
	expect(await minutes()).toBeNull();
});

it("goes on when a background command's end wakes the thread, however long it ran", async () => {
	await start();
	await command({ id: "c1", label: "tests", startedAt: 1 });
	await end();
	await age(50);
	await commandEnds();
	await start();
	expect(await minutes()).toBe(50);
	await end();
	expect(await minutes()).toBeNull();
});

it("a dev server left running does not join tomorrow's question to today's work", async () => {
	await start();
	await command({ id: "c1", label: "dev server", startedAt: 1 });
	await end();
	await age(1_000);
	await start();
	expect(await minutes()).toBe(0);
});

it("goes on with a message that waited behind the turn, also after Send now stopped it", async () => {
	for (const as of ["completed", "idle"]) {
		await start();
		await age(20);
		const id = randomUUID();
		await db.query(
			`insert into agent_peer_inbox(id,recipient_id,message,queued_send) values($1,$2,'next','{}')`,
			[id, thread],
		);
		await end(thread, as);
		await start();
		await db.query("delete from agent_peer_inbox where id=$1", [id]);
		expect(await minutes(), as).toBe(20);
		await end();
	}
});

it("ends when stopped, failed or waiting for the person, even with a subagent running", async () => {
	const child = await session("Helper", thread);
	await start(child);
	for (const as of ["idle", "failed"]) {
		await start();
		await end(thread, as);
		expect(await minutes(), as).toBeNull();
	}
	await start();
	await db.query("select agent_session_append_rows($1,$2::jsonb)", [
		thread,
		JSON.stringify([{ kind: "userQuestion", id: "q1" }]),
	]);
	await end();
	expect(await minutes(), "asks the person").toBeNull();
});

it("a write that leaves the state alone leaves the time alone", async () => {
	await start();
	await age(5);
	await db.query(
		"update agent_session set turn_status=turn_status,title='x' where id=$1",
		[thread],
	);
	expect(await minutes()).toBe(5);
});

it("lists the start only while the thread works, and null for a turn from before the column", async () => {
	const listed = async () =>
		(await listSidebarAgentSessions(user, project.id)).find(
			(row) => row.id === thread,
		);
	expect((await listed())?.workedSince).toBeUndefined();
	await start();
	await db.query(
		`insert into api_turn(id,session_id,user_id,connection_revision,model_id,state,messages,items) values($1,$2,$3,gen_random_uuid(),'m','running','[]','[]')`,
		[randomUUID(), thread, user],
	);
	await age(12);
	const since = Date.parse((await listed())?.workedSince ?? "");
	expect(Math.round((Date.now() - since) / 60_000)).toBe(12);
	await db.query("update agent_session set work_started_at=null where id=$1", [
		thread,
	]);
	expect((await listed())?.workedSince).toBeUndefined();
	await command({ id: "c1", label: "dev server", startedAt: 1 });
	await age(12);
	await end();
	await db.query("update api_turn set state='completed' where session_id=$1", [
		thread,
	]);
	expect(await minutes(), "kept for the command").toBe(12);
	expect((await listed())?.workedSince).toBeUndefined();
});

it("adds no write: a turn's start and end write as many rows as without the trigger", async () => {
	const child = await session("Helper", thread);
	const writes = async (trigger: "enable" | "disable") => {
		await db.exec("begin");
		await db.exec(
			`alter table agent_session ${trigger} trigger agent_session_work_started_at`,
		);
		const count = async () =>
			(
				await db.query<{ n: number }>(
					"select pg_stat_get_xact_tuples_updated('agent_session'::regclass)::int as n",
				)
			).rows[0]?.n ?? 0;
		const before = await count();
		await start(child);
		await start();
		await end();
		await start();
		await end(thread, "failed");
		const written = (await count()) - before;
		await db.exec("rollback");
		return written;
	};
	const without = await writes("disable");
	expect(without).toBeGreaterThanOrEqual(5);
	expect(await writes("enable")).toBe(without);
});

it("only the trigger writes the column", () => {
	const writers = globSync([
		"src/**/*.ts",
		"packages/*/src/**/*.ts",
		"scripts/**/*.ts",
	]).filter(
		(file) =>
			// The Mac's own store has its own column and its own one writer (store.ts).
			!/\.test\.ts$|node_modules|desktop\/src\/local\/store-chats\//.test(
				file,
			) && /work_started_at\s*=(?!=)/.test(readFileSync(file, "utf8")),
	);
	expect(writers).toEqual([]);
	const migrations = globSync("supabase/migrations/*.sql").filter((file) =>
		/work_started_at\s*:?=/.test(readFileSync(file, "utf8")),
	);
	expect(migrations).toEqual([
		"supabase/migrations/20261231200000_work_started_at.sql",
	]);
});
