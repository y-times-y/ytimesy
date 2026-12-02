import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * Y² placed on a computer, on a real Postgres engine (PGlite): the chat is
 * placed, follows the person's choice of computer, and goes back to the cloud
 * as a fresh chat. The migrations are the ones the local-chat tests load.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const devices = await import("./local-devices");

let db: PGlite;
const Y2 = randomUUID();
const CHAT = randomUUID();
const FOLDER = "/Users/alice/code/app";
const { localModelOptions } = await import("#/domain/local-route");
const MODEL = localModelOptions(["openai"])[0]?.id as string;

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid,
	 chat_role text,archived_at timestamptz,listed_model_id text,harness text);
	create table public.api_turn(id uuid primary key,session_id uuid,user_id text,state text,
	 lease_id uuid,heartbeat_at timestamptz,cancel_requested boolean default false,
	 executor text not null default 'node' check (executor in ('node','durable-object')),
	 run_attempts integer not null default 0,created_at timestamptz default now(),updated_at timestamptz,
	 training_eligible boolean not null default false,connection_revision text,
	 connection_id uuid,model_id text,settings jsonb not null default '{}',failover jsonb,
	 items jsonb not null default '[]',messages jsonb not null default '[]');
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	for (const file of [
		"20261121200000_local_devices.sql",
		"20261130110000_local_device_capabilities.sql",
		"20261201090000_chat_device_adopt_branch.sql",
	])
		await db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));
	await db.query(
		`insert into agent_session(id,user_id,project_id,chat_role,listed_model_id,harness,turn_status)
		 values($1,'alice','p1','y2','gpt-6-sol','codex','idle')`,
		[Y2],
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id,turn_status) values($1,'alice','p1','idle')",
		[CHAT],
	);
});
afterEach(() => db.close());

async function laptop(name = "Laptop") {
	const id = await devices.createLocalDevice({ userId: "alice", name });
	await devices.touchLocalDevice("alice", id, {
		running: 0,
		capabilities: {
			providers: ["openai"],
			folders: [{ name: "app", path: FOLDER, repo: "a/app" }],
		},
	});
	return id;
}

const place = (deviceId: string, modelId = MODEL, folder = FOLDER) =>
	devices.placeYSquaredOnComputer({
		userId: "alice",
		projectId: "p1",
		deviceId,
		folder,
		modelId,
	});
const row = async () =>
	(
		await db.query<{
			execution_place: string;
			device_id: string | null;
			device_folder: string | null;
			listed_model_id: string;
			harness: string;
			archived_at: unknown;
		}>(
			"select execution_place,device_id,device_folder,listed_model_id,harness,archived_at from agent_session where id=$1",
			[Y2],
		)
	).rows[0];

it("places Y² on an online computer with one of its models and withdraws its training", async () => {
	const id = await laptop();
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,training_eligible) values($1,$2,'alice','completed',true)",
		[randomUUID(), Y2],
	);
	expect(await place(id)).toBe(Y2);
	expect(await row()).toMatchObject({
		execution_place: "device",
		device_id: id,
		device_folder: FOLDER,
		listed_model_id: MODEL,
		harness: "api",
	});
	const eligible = await db.query(
		"select 1 from api_turn where session_id=$1 and training_eligible",
		[Y2],
	);
	expect(eligible.rows).toHaveLength(0);
	expect((await devices.chatPlacement("alice", Y2))?.place).toBe("device");
});

it("refuses a cloud model, a folder the computer did not offer, and an offline computer", async () => {
	const id = await laptop();
	await expect(place(id, "gpt-6-sol")).rejects.toThrow(
		/model on that computer/i,
	);
	await expect(place(id, MODEL, "/elsewhere")).rejects.toThrow(/folder/i);
	await expect(
		devices.placeYSquaredOnComputer({
			userId: "alice",
			projectId: "p1",
			deviceId: id,
			folder: FOLDER,
			modelId: MODEL,
			now: Date.now() + 10 * 60_000,
		}),
	).rejects.toThrow(/offline/i);
	expect((await row())?.execution_place).toBe("cloud");
});

it("is refused while Y² works or has a turn waiting", async () => {
	const id = await laptop();
	await db.query("update agent_session set turn_status='running' where id=$1", [
		Y2,
	]);
	await expect(place(id)).rejects.toThrow(/working/);
	await db.query("update agent_session set turn_status='idle' where id=$1", [
		Y2,
	]);
	await db.query(
		"insert into api_turn(id,session_id,user_id,state) values($1,$2,'alice','queued')",
		[randomUUID(), Y2],
	);
	await expect(place(id)).rejects.toThrow(/working/);
});

it("a computer's Y² follows the computer the person places a chat of the project on", async () => {
	const first = await laptop("First");
	const second = await laptop("Second");
	await place(first);
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: CHAT,
		deviceId: second,
		folder: FOLDER,
	});
	expect((await row())?.device_id).toBe(second);
});

it("does not follow to a computer that lacks its model, nor while Y² works, and a cloud Y² stays in the cloud", async () => {
	const first = await laptop("First");
	const bare = await devices.createLocalDevice({
		userId: "alice",
		name: "Bare",
	});
	await devices.touchLocalDevice("alice", bare, {
		running: 0,
		capabilities: {
			providers: ["anthropic"],
			folders: [{ name: "app", path: FOLDER, repo: "a/app" }],
		},
	});
	await place(first);
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: CHAT,
		deviceId: bare,
		folder: FOLDER,
	});
	expect((await row())?.device_id).toBe(first);
	// Working: stays.
	const second = await laptop("Second");
	await db.query("update agent_session set turn_status='running' where id=$1", [
		Y2,
	]);
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: CHAT,
		deviceId: second,
		folder: FOLDER,
	});
	expect((await row())?.device_id).toBe(first);
	// A Y² in the cloud is never placed by a local chat.
	await db.query(
		"update agent_session set execution_place='cloud',device_id=null,device_folder=null,turn_status='idle' where id=$1",
		[Y2],
	);
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: CHAT,
		deviceId: second,
		folder: FOLDER,
	});
	expect((await row())?.execution_place).toBe("cloud");
});

it("takes Y² off a computer by archiving it, so the cloud gets a fresh one", async () => {
	const id = await laptop();
	expect(await devices.archiveComputerYSquared("alice", "p1")).toBe(false);
	await place(id);
	expect(await devices.archiveComputerYSquared("alice", "p1")).toBe(true);
	expect((await row())?.archived_at).not.toBeNull();
	expect(await devices.archiveComputerYSquared("alice", "p1")).toBe(false);
});

it("defaults to the computer the person last used for a chat of the project, if online", async () => {
	const first = await laptop("First");
	const second = await laptop("Second");
	expect(await devices.defaultYSquaredComputer("alice", "p1")).toBeNull();
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: CHAT,
		deviceId: first,
		folder: FOLDER,
	});
	expect(await devices.defaultYSquaredComputer("alice", "p1")).toEqual({
		deviceId: first,
		folder: FOLDER,
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: CHAT,
		deviceId: second,
		folder: FOLDER,
	});
	expect(await devices.defaultYSquaredComputer("alice", "p1")).toEqual({
		deviceId: second,
		folder: FOLDER,
	});
	// Offline: no default.
	expect(
		await devices.defaultYSquaredComputer(
			"alice",
			"p1",
			Date.now() + 10 * 60_000,
		),
	).toBeNull();
});
