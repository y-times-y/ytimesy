import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The SQL of moving a local chat to the cloud, on a real Postgres engine
 * (PGlite): which items the server holds, filling in only the ones it lacks
 * (never touching a row of the running turn), and flipping the chat's place
 * from the computer's own running turn.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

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
	await db.exec(`
	create table agent_session(id uuid primary key,user_id text,project_id text,
	 execution_place text not null default 'cloud',device_id uuid,device_folder text,device_adopt_branch text,
	 turn_status text,updated_at timestamptz,selected_branch text,working_branch text,
	 chat_role text,items_rev bigint not null default 0);
	create table agent_session_item(session_id uuid not null references agent_session(id) on delete cascade,
	 position integer not null,kind text,item_id text,starts_turn boolean not null,item jsonb not null,
	 rev bigint not null default 0,primary key(session_id,position));
	create function agent_session_item_starts_turn(it jsonb) returns boolean language sql immutable as $$
	 select coalesce(it->>'kind'='userMessage',false) $$;`);
	const device = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,execution_place,device_id,device_folder,turn_status) values($1,'alice','p1','device',$2,'/work/app','running'),($3,'bob','p2','device',$2,'/x','idle')",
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
	expect(await move.deviceChatItemIds("alice", chat)).toEqual(["u1", "a1"]);
	expect(await move.deviceChatItemIds("bob", chat)).toBeNull();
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
