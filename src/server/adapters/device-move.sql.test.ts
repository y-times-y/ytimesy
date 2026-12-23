import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The SQL of moving a local chat to the cloud, on a real Postgres engine
 * (PGlite): which items the server holds, filling in only the ones it lacks
 * (never touching a row of the running turn), and flipping the chat's place
 * from the computer's own running turn.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({
	database: () => {
		const run = (sql: string, values?: unknown[]) =>
			(holder.db as PGlite)
				.query(sql, values)
				.then((r) => ({ ...r, rowCount: r.affectedRows ?? r.rows.length }));
		return {
			query: run,
			connect: async () => ({ query: run, release: () => {} }),
		};
	},
}));

const move = await import("./device-move");

let db: PGlite;
const chat = randomUUID();
const other = randomUUID();

const user = (id: string, text: string) => ({
	kind: "userMessage",
	id,
	text,
});
const agent = (id: string, text: string) => ({
	kind: "agentMessage",
	id,
	text,
	phase: "final_answer",
});

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	// The real migration's triggers, on the columns they read.
	await db.exec(`
	create table agent_session(id uuid primary key,user_id text,project_id text,
	 title text not null default 'New session',briefing text,items jsonb not null default '[]',
	 task_prompt text,task_summary text,selected_branch text,base_branch text,working_branch text,
	 execution_place text not null default 'cloud',device_id uuid,device_folder text,device_adopt_branch text,
	 turn_status text,updated_at timestamptz,chat_role text,items_rev bigint not null default 0,
	 thread_number integer);
	create table project(id text primary key,thread_counter integer not null default 0);
	create table agent_session_item(session_id uuid not null references agent_session(id) on delete cascade,
	 position integer not null,kind text,item_id text,starts_turn boolean not null,item jsonb not null,
	 rev bigint not null default 0,primary key(session_id,position));
	create table agent_task_command_receipt(parent_session_id uuid,request_id text,status text,response jsonb);
	create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb);
	create table api_turn(id uuid primary key,session_id uuid not null,user_id text not null,
	 messages jsonb not null default '[]',items jsonb not null default '[]');
	create table api_turn_message(turn_id uuid references api_turn(id),position int,message jsonb);
	create function agent_session_item_starts_turn(it jsonb) returns boolean language sql immutable as $$
	 select coalesce(it->>'kind'='userMessage',false) $$;`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261203030000_content_home.sql",
			"utf8",
		),
	);
	const device = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,title,execution_place,device_id,device_folder,turn_status,content_home) values($1,'alice','p1','Chat on Mac','device',$2,'folder:abc','running','device'),($3,'bob','p2','Chat on Mac','device',$2,'folder:def','idle','device')",
		[chat, device, other],
	);
	await db.query("update agent_session set device_id=$2 where id=$1", [
		chat,
		device,
	]);
	(globalThis as { __device?: string }).__device = device;
});
afterEach(() => db.close());

const deviceId = () => (globalThis as { __device?: string }).__device as string;

it("lists the item ids the server holds, in order, for the owner only", async () => {
	await move.restoreDeviceChatItems("alice", chat, 0, [
		user("u1", "hi"),
		agent("a1", "hello"),
	]);
	expect(await move.deviceChatMoveState("alice", chat)).toEqual({
		ids: ["u1", "a1"],
		contentHome: "account",
	});
	expect(await move.deviceChatMoveState("bob", chat)).toBeNull();
});

it("fills in missing items and leaves rows after the range alone", async () => {
	await move.restoreDeviceChatItems("alice", chat, 0, [
		user("u1", "one"),
		agent("a1", "uno"),
		user("u2", "two (running turn)"),
	]);
	// The computer holds u1, a1 and a2 where the server has the running turn's
	// u2: the range it writes stops before the running turn.
	const count = await move.restoreDeviceChatItems("alice", chat, 1, [
		agent("a1", "uno, whole"),
	]);
	expect(count).toBe(1);
	const rows = await db.query<{ item_id: string; item: { text: string } }>(
		"select item_id, item from agent_session_item where session_id=$1 order by position",
		[chat],
	);
	expect(rows.rows.map((row) => row.item_id)).toEqual(["u1", "a1", "u2"]);
	expect(rows.rows[1]?.item.text).toBe("uno, whole");
	expect(rows.rows[2]?.item.text).toBe("two (running turn)");
});

it("writes nothing twice and refuses another user's chat", async () => {
	const items = [user("u1", "one"), agent("a1", "uno")];
	await move.restoreDeviceChatItems("alice", chat, 0, items);
	const revision = async () =>
		(
			await db.query<{ items_rev: string }>(
				"select items_rev from agent_session where id=$1",
				[chat],
			)
		).rows[0]?.items_rev;
	const first = await revision();
	await move.restoreDeviceChatItems("alice", chat, 0, items);
	const rows = await db.query("select * from agent_session_item");
	expect(rows.rows).toHaveLength(2);
	expect(Number(await revision())).toBeGreaterThanOrEqual(Number(first));
	expect(await move.restoreDeviceChatItems("bob", chat, 0, items)).toBeNull();
});

it("places the chat in the cloud from its own running turn, on the pushed branch", async () => {
	const moved = await move.placeChatInCloudFromOwnTurn({
		userId: "alice",
		sessionId: chat,
		deviceId: deviceId(),
		branch: `ytimesy/${chat.slice(0, 8)}`,
		projectId: null,
	});
	expect(moved).toBe(true);
	const row = (
		await db.query<{
			execution_place: string;
			device_id: string | null;
			selected_branch: string;
			working_branch: string;
			project_id: string;
			turn_status: string;
		}>("select * from agent_session where id=$1", [chat])
	).rows[0];
	expect(row).toMatchObject({
		execution_place: "cloud",
		device_id: null,
		selected_branch: `ytimesy/${chat.slice(0, 8)}`,
		working_branch: `ytimesy/${chat.slice(0, 8)}`,
		project_id: "p1",
		// The turn that moved it still settles itself.
		turn_status: "running",
	});
});

it("links a new project and refuses another computer or a chat already in the cloud", async () => {
	expect(
		await move.placeChatInCloudFromOwnTurn({
			userId: "alice",
			sessionId: chat,
			deviceId: randomUUID(),
			branch: "b",
			projectId: null,
		}),
	).toBe(false);
	expect(
		await move.placeChatInCloudFromOwnTurn({
			userId: "alice",
			sessionId: chat,
			deviceId: deviceId(),
			branch: "b",
			projectId: "p9",
		}),
	).toBe(true);
	expect(
		(
			await db.query<{ project_id: string }>(
				"select project_id from agent_session where id=$1",
				[chat],
			)
		).rows[0]?.project_id,
	).toBe("p9");
	expect(
		await move.placeChatInCloudFromOwnTurn({
			userId: "alice",
			sessionId: chat,
			deviceId: deviceId(),
			branch: "b",
			projectId: null,
		}),
	).toBe(false);
});

const state = async (id: string) =>
	(
		await db.query<{
			execution_place: string;
			content_home: string;
			device_id: string | null;
			device_folder: string | null;
			items_rev: string;
			items: number;
		}>(
			`select execution_place,content_home,device_id,device_folder,items_rev::text,
			 (select count(*)::int from agent_session_item i where i.session_id=s.id) as items
			 from agent_session s where id=$1`,
			[id],
		)
	).rows[0];

it("a content-free chat refuses item writes until the move makes its content the account's", async () => {
	// The migration's trigger: a device chat's items are refused, a raw insert too.
	await expect(
		db.query(
			"insert into agent_session_item(session_id,position,item_id,starts_turn,item) values($1,0,'x',true,'{}')",
			[chat],
		),
	).rejects.toThrow("device chat content is not stored here");
	expect(await move.deviceChatMoveState("alice", chat)).toEqual({
		ids: [],
		contentHome: "device",
	});
	// The move's own write: content home and items in one transaction.
	expect(
		await move.restoreDeviceChatItems("alice", chat, 0, [
			user("u1", "hi"),
			agent("a1", "hello"),
		]),
	).toBe(2);
	expect(await state(chat)).toMatchObject({
		execution_place: "device",
		content_home: "account",
		items: 2,
	});
	// Still on the computer until the commit; then cloud, account, no computer.
	expect(
		await move.placeChatInCloudFromOwnTurn({
			userId: "alice",
			sessionId: chat,
			deviceId: deviceId(),
			branch: "ytimesy/x",
			projectId: null,
		}),
	).toBe(true);
	expect(await state(chat)).toMatchObject({
		execution_place: "cloud",
		content_home: "account",
		device_id: null,
		device_folder: null,
		items: 2,
	});
});

it("writes the items of this chat only: another device chat stays content-free and empty", async () => {
	await move.restoreDeviceChatItems("alice", chat, 0, [user("u1", "hi")]);
	expect(await state(other)).toMatchObject({
		content_home: "device",
		items: 0,
	});
	// Bob's chat still refuses content, and alice's call cannot write into it.
	expect(
		await move.restoreDeviceChatItems("alice", other, 0, [user("u9", "no")]),
	).toBeNull();
	await expect(
		db.query(
			"insert into agent_session_item(session_id,position,item_id,starts_turn,item) values($1,0,'x',true,'{}')",
			[other],
		),
	).rejects.toThrow("device chat content is not stored here");
});

it("a failed item write rolls back: no item, the chat still content-free on its computer", async () => {
	// A malformed item (an array has no kind) is accepted by SQL, so force the
	// failure with a statement the engine rejects: a position that overflows.
	await expect(
		move.restoreDeviceChatItems("alice", chat, 2_147_483_647, [
			user("u1", "a"),
			user("u2", "b"),
		]),
	).rejects.toThrow();
	expect(await state(chat)).toMatchObject({
		execution_place: "device",
		content_home: "device",
		device_folder: "folder:abc",
		items: 0,
		items_rev: "0",
	});
});

it("aborting a half-moved chat deletes its items and makes it content-free again", async () => {
	await move.restoreDeviceChatItems("alice", chat, 0, [
		user("u1", "hi"),
		agent("a1", "hello"),
	]);
	expect(await move.abortDeviceChatMove("bob", chat)).toBe(false);
	expect(await state(chat)).toMatchObject({ items: 2 });
	expect(await move.abortDeviceChatMove("alice", chat)).toBe(true);
	expect(await state(chat)).toMatchObject({
		execution_place: "device",
		content_home: "device",
		device_id: deviceId(),
		device_folder: "folder:abc",
		items: 0,
		items_rev: "0",
	});
	// Content-free again: the trigger refuses once more, and a retry works.
	await expect(
		db.query(
			"insert into agent_session_item(session_id,position,item_id,starts_turn,item) values($1,0,'x',true,'{}')",
			[chat],
		),
	).rejects.toThrow("device chat content is not stored here");
	expect(
		await move.restoreDeviceChatItems("alice", chat, 0, [user("u1", "hi")]),
	).toBe(1);
});

it("never aborts a chat already in the cloud", async () => {
	await move.restoreDeviceChatItems("alice", chat, 0, [user("u1", "hi")]);
	await move.placeChatInCloudFromOwnTurn({
		userId: "alice",
		sessionId: chat,
		deviceId: deviceId(),
		branch: "b",
		projectId: null,
	});
	expect(await move.abortDeviceChatMove("alice", chat)).toBe(false);
	expect(await state(chat)).toMatchObject({
		execution_place: "cloud",
		content_home: "account",
		items: 1,
	});
});
