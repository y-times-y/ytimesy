import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Training eligibility for local chats, at any time (PGlite; see local-devices.sql.test.ts). */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: async () => {},
}));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));

const devices = await import("./local-devices");
const { trainingEligibleAtTurnStart } = await import("./training-consent");

let db: PGlite;
const chat = randomUUID();
const helper = randomUUID();

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid,chat_role text);
	create table public.api_turn(id uuid primary key,session_id uuid,user_id text,state text,
	 lease_id uuid,heartbeat_at timestamptz,cancel_requested boolean default false,
	 executor text not null default 'node' check (executor in ('node','durable-object')),
	 run_attempts integer not null default 0,created_at timestamptz default now(),updated_at timestamptz,
	 training_eligible boolean not null default false);
	create table public.agent_task_command_receipt(parent_session_id uuid,request_id text);
	create table public.training_consent(user_id text primary key,enabled boolean);
	create table public.project(id text primary key,training_excluded boolean default false);
	insert into auth_user values ('alice');
	insert into training_consent values ('alice',true); insert into project(id) values ('p1');
	create role anon; create role authenticated;`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261121200000_local_devices.sql",
			"utf8",
		),
	);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261201090000_chat_device_adopt_branch.sql",
			"utf8",
		),
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id) values($1,'alice','p1')",
		[chat],
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id,parent_session_id) values($1,'alice','p1',$2)",
		[helper, chat],
	);
});
afterEach(() => db.close());

const eligible = async (session: string) =>
	(
		await db.query<{ eligible: boolean }>(
			`select ${trainingEligibleAtTurnStart("$1", "$2")} as eligible`,
			["alice", session],
		)
	).rows[0]?.eligible;

it("withdraws the eligibility of cloud turns already stored when the chat moves to a computer", async () => {
	const turn = randomUUID();
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,training_eligible) values($1,$2,'alice','completed',true)",
		[turn, chat],
	);
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/app",
	});
	const row = await db.query<{ training_eligible: boolean }>(
		"select training_eligible from api_turn where id=$1",
		[turn],
	);
	expect(row.rows[0]?.training_eligible).toBe(false);
});

it("never makes a cloud helper of a chat that ran on a computer eligible", async () => {
	expect(await eligible(helper)).toBe(true);
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/app",
	});
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,executor,device_id) values($1,$2,'alice','completed','device',$3)",
		[randomUUID(), chat, laptop],
	);
	await devices.placeChatInCloud("alice", chat);
	// The parent is in the cloud again, but its history came from the computer.
	expect(await eligible(chat)).toBe(false);
	expect(await eligible(helper)).toBe(false);
});
