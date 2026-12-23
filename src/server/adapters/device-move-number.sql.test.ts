import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * A chat that moves to the cloud into another project takes that project's
 * next thread number, over the real migration
 * (20261118120000_thread_number.sql). It kept its old one: the project's
 * counter did not know it, so the next new chat there, or a second move, was
 * refused as a duplicate.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({
	database: () => ({
		query: (sql: string, values?: unknown[]) =>
			(holder.db as PGlite)
				.query(sql, values)
				.then((r) => ({ ...r, rowCount: r.affectedRows ?? r.rows.length })),
	}),
}));
const { placeChatInCloudFromOwnTurn } = await import("./device-move");

const HOME = "11111111-1111-4111-8111-111111111111";
const REPO = "22222222-2222-4222-8222-222222222222";
const DEVICE = "33333333-3333-4333-8333-333333333333";
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let db: PGlite;

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table project(id uuid primary key);
	 create table agent_session(id uuid primary key,user_id text,project_id uuid,
	  parent_session_id uuid,chat_role text,created_at timestamptz not null default now(),
	  execution_place text not null default 'device',content_home text,device_id uuid,
	  device_folder text,device_adopt_branch text,selected_branch text,working_branch text,
	  updated_at timestamptz);`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261118120000_thread_number.sql",
			"utf8",
		),
	);
	await db.query("insert into project(id) values($1),($2)", [HOME, REPO]);
});
afterEach(() => db.close());

const add = (n: number, project: string | null) =>
	db.query(
		"insert into agent_session(id,user_id,project_id,device_id) values($1,'alice',$2,$3)",
		[id(n), project, DEVICE],
	);
const moveTo = (n: number, projectId: string | null, deviceId = DEVICE) =>
	placeChatInCloudFromOwnTurn({
		userId: "alice",
		sessionId: id(n),
		deviceId,
		branch: "b",
		projectId,
	});
const numberOf = async (n: number) =>
	(
		await db.query<{ thread_number: number | null }>(
			"select thread_number from agent_session where id=$1",
			[id(n)],
		)
	).rows[0]?.thread_number;
const counter = async (project: string) =>
	(
		await db.query<{ thread_counter: number }>(
			"select thread_counter from project where id=$1",
			[project],
		)
	).rows[0]?.thread_counter;

it("a new chat in the project a chat moved to gets the number after it", async () => {
	await add(1, HOME);
	expect(await moveTo(1, REPO)).toBe(true);
	expect(await numberOf(1)).toBe(1);
	await add(2, REPO);
	expect(await numberOf(2)).toBe(2);
});

it("moves where its own number is already taken", async () => {
	await add(1, HOME);
	await add(2, REPO);
	await add(3, REPO);
	expect(await moveTo(1, REPO)).toBe(true);
	expect(await numberOf(1)).toBe(3);
	expect(await counter(REPO)).toBe(3);
	// The number it left behind is not given out again.
	await add(4, HOME);
	expect(await numberOf(4)).toBe(2);
});

it("two chats moved at once get two numbers", async () => {
	await add(1, HOME);
	await add(2, HOME);
	expect(await Promise.all([moveTo(1, REPO), moveTo(2, REPO)])).toEqual([
		true,
		true,
	]);
	expect([await numberOf(1), await numberOf(2)].sort()).toEqual([1, 2]);
	expect(await counter(REPO)).toBe(2);
});

it("a move within its project, or to none named, keeps the number", async () => {
	await add(1, HOME);
	await add(2, HOME);
	expect(await moveTo(2, HOME)).toBe(true);
	expect(await moveTo(1, null)).toBe(true);
	expect([await numberOf(1), await numberOf(2)]).toEqual([1, 2]);
	expect(await counter(HOME)).toBe(2);
});

it("a chat that had no project gets its first number", async () => {
	await add(1, null);
	expect(await numberOf(1)).toBeNull();
	expect(await moveTo(1, REPO)).toBe(true);
	expect(await numberOf(1)).toBe(1);
});

it("a refused move, or the same move again, uses up no number", async () => {
	await add(1, HOME);
	expect(await moveTo(1, REPO, id(9))).toBe(false);
	expect(await counter(REPO)).toBe(0);
	expect(await moveTo(1, REPO)).toBe(true);
	expect(await moveTo(1, REPO)).toBe(false);
	expect(await counter(REPO)).toBe(1);
});

it("a project an earlier move left behind its own chats is right again after a move", async () => {
	await add(1, HOME);
	await add(2, HOME);
	// What the old move wrote: the chat's number, and a counter that missed it.
	await db.query("update agent_session set project_id=$2 where id=$1", [
		id(2),
		REPO,
	]);
	await db.query("update project set thread_counter=1 where id=$1", [REPO]);
	await expect(add(3, REPO)).rejects.toThrow(/agent_session_thread_number/);
	expect(await moveTo(1, REPO)).toBe(true);
	expect(await numberOf(1)).toBe(3);
	await add(3, REPO);
	expect(await numberOf(3)).toBe(4);
});
