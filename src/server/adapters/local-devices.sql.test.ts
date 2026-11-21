import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The local-chat SQL on a real Postgres engine (PGlite): the migration as
 * written (supabase/migrations/20261121120000_local_devices.sql) over the
 * columns it changes, then pairing, placement, the device claim, revocation
 * and the requeue of a lost device turn.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: async () => {},
}));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));

const { claimDeviceTurn, requeueInterruptedBoxTurns } = await import(
	"./api-turns"
);
const devices = await import("./local-devices");

let db: PGlite;
const chat = randomUUID();

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz);
	create table public.api_turn(id uuid primary key,session_id uuid,user_id text,state text,
	 lease_id uuid,heartbeat_at timestamptz,cancel_requested boolean default false,
	 executor text not null default 'node' check (executor in ('node','durable-object')),
	 run_attempts integer not null default 0,created_at timestamptz default now(),updated_at timestamptz);
	create table public.agent_task_command_receipt(parent_session_id uuid,request_id text);
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261121120000_local_devices.sql",
			"utf8",
		),
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id) values($1,'alice','p1')",
		[chat],
	);
});
afterEach(() => db.close());

async function queueTurn(deviceId: string, user = "alice") {
	const id = randomUUID();
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,executor,device_id) values($1,$2,$3,'queued','device',$4)",
		[id, chat, user, deviceId],
	);
	return id;
}

it("the migration keeps old executors and adds device", async () => {
	await expect(
		db.query(
			"insert into api_turn(id,session_id,user_id,state,executor) values($1,$2,'alice','queued','elsewhere')",
			[randomUUID(), chat],
		),
	).rejects.toThrow(/api_turn_executor_check/);
	await queueTurn(randomUUID());
	// A device chat must name its folder.
	await expect(
		db.query("update agent_session set execution_place='device' where id=$1", [
			chat,
		]),
	).rejects.toThrow(/agent_session_device_placement/);
});

it("pairs, places a chat, claims only that device's turns, and stops after revocation", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Alice's MacBook",
		platform: "darwin",
	});
	const other = await devices.createLocalDevice({
		userId: "alice",
		name: "Desktop",
	});
	expect(await devices.localDeviceActive("alice", laptop)).toBe(true);
	expect(await devices.localDeviceActive("bob", laptop)).toBe(false);

	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	expect(await devices.chatPlacement("alice", chat)).toEqual({
		place: "device",
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	// Bob cannot place Alice's chat, nor on Alice's computer.
	await expect(
		devices.placeChatOnDevice({
			userId: "bob",
			sessionId: chat,
			deviceId: laptop,
			folder: "/x",
		}),
	).rejects.toThrow(/not paired/);

	const turn = await queueTurn(laptop);
	expect(await claimDeviceTurn("alice", other)).toBeNull();
	expect(await claimDeviceTurn("bob", laptop)).toBeNull();
	const claimed = await claimDeviceTurn("alice", laptop);
	expect(claimed?.id).toBe(turn);
	expect(claimed?.state).toBe("running");
	expect(claimed?.lease_id).toBeTruthy();
	expect(await claimDeviceTurn("alice", laptop)).toBeNull();

	expect(await devices.touchLocalDevice("alice", laptop, { running: 1 })).toBe(
		true,
	);
	expect((await devices.listLocalDevices("alice")).map((d) => d.name)).toEqual([
		"Alice's MacBook",
		"Desktop",
	]);
	expect(await devices.revokeLocalDevice("alice", laptop)).toBe(true);
	expect(await devices.localDeviceActive("alice", laptop)).toBe(false);
	expect(await devices.touchLocalDevice("alice", laptop, { running: 0 })).toBe(
		false,
	);
	expect((await devices.listLocalDevices("alice")).map((d) => d.name)).toEqual([
		"Desktop",
	]);
});

it("a device's lost turn waits for that device again, and the chat can move to the cloud", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/home/alice/app",
	});
	const turn = await queueTurn(laptop);
	await claimDeviceTurn("alice", laptop);
	await db.query(
		"update api_turn set heartbeat_at=now()-interval '2 minutes' where id=$1",
		[turn],
	);
	expect(await requeueInterruptedBoxTurns()).toBe(1);
	const row = await db.query<{ state: string; run_attempts: number }>(
		"select state,run_attempts from api_turn where id=$1",
		[turn],
	);
	expect(row.rows[0]).toEqual({ state: "queued", run_attempts: 1 });
	expect((await claimDeviceTurn("alice", laptop))?.id).toBe(turn);

	// Not while a turn runs; then yes.
	await db.query("update agent_session set turn_status='running' where id=$1", [
		chat,
	]);
	expect(await devices.placeChatInCloud("alice", chat)).toBe(false);
	await db.query(
		"update agent_session set turn_status='completed' where id=$1",
		[chat],
	);
	expect(await devices.placeChatInCloud("alice", chat)).toBe(true);
	expect(await devices.chatPlacement("alice", chat)).toEqual({
		place: "cloud",
	});
});
