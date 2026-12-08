import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * A computer that pairs again with the same install key is the same computer
 * (no second row, so no second computer Super agent); a different key, or a key
 * whose computer was removed, is a new one. On PGlite, with the migration as
 * written (supabase/migrations/20261209000000_local_device_computer_key.sql).
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: async () => {},
}));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));

const devices = await import("./local-devices");

const KEY = "11111111-1111-4111-8111-111111111111";
const OTHER_KEY = "22222222-2222-4222-8222-222222222222";
let db: PGlite;

const migrate = async (file: string) =>
	db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(content_home text not null default 'account', id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid,chat_role text);
	create table public.api_turn(content_home text not null default 'account', id uuid primary key,session_id uuid,user_id text,state text,
	 lease_id uuid,heartbeat_at timestamptz,cancel_requested boolean default false,
	 executor text not null default 'node' check (executor in ('node','durable-object')),
	 run_attempts integer not null default 0,created_at timestamptz default now(),updated_at timestamptz,
	 training_eligible boolean not null default false,connection_revision text,
	 connection_id uuid,model_id text,settings jsonb not null default '{}',failover jsonb,
	 items jsonb not null default '[]',messages jsonb not null default '[]');
	create function public.api_turn_effective_messages(t public.api_turn) returns jsonb language sql as $$ select t.messages $$;
	create table public.agent_task_command_receipt(parent_session_id uuid,request_id text,status text,response jsonb,completed_at timestamptz,primary key(parent_session_id,request_id));
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	for (const file of [
		"20261121200000_local_devices.sql",
		"20261130110000_local_device_capabilities.sql",
		"20261202130000_local_device_remote_starts.sql",
		"20261203020000_local_first_hub.sql",
		"20261201090000_chat_device_adopt_branch.sql",
		"20261209000000_local_device_computer_key.sql",
	])
		await migrate(file);
});
afterEach(() => db.close());

const count = async (user = "alice") =>
	(
		await db.query<{ n: number }>(
			"select count(*)::int n from local_device where user_id=$1 and revoked_at is null",
			[user],
		)
	).rows[0]?.n;

it("pairing again with the same key is the same computer: no second row", async () => {
	const first = await devices.createLocalDevice({
		userId: "alice",
		name: "Het.local",
		computerKey: KEY,
	});
	const again = await devices.createLocalDevice({
		userId: "alice",
		name: "Het.local",
		platform: "darwin",
		version: "0.2.0",
		computerKey: KEY,
	});
	expect(again).toBe(first);
	expect(await count()).toBe(1);
	// What the computer says about itself is refreshed on the same row.
	const row = await db.query<{ platform: string; version: string }>(
		"select platform, version from local_device where id=$1",
		[first],
	);
	expect(row.rows[0]).toEqual({ platform: "darwin", version: "0.2.0" });
});

it("a different key, no key, or another account is a new computer", async () => {
	const first = await devices.createLocalDevice({
		userId: "alice",
		name: "Mac",
		computerKey: KEY,
	});
	expect(
		await devices.createLocalDevice({
			userId: "alice",
			name: "Mac",
			computerKey: OTHER_KEY,
		}),
	).not.toBe(first);
	expect(
		await devices.createLocalDevice({ userId: "alice", name: "Mac" }),
	).not.toBe(first);
	expect(
		await devices.createLocalDevice({
			userId: "bob",
			name: "Mac",
			computerKey: KEY,
		}),
	).not.toBe(first);
	expect(await count()).toBe(3);
});

it("a removed computer is never brought back by its key: pairing makes a new one", async () => {
	const first = await devices.createLocalDevice({
		userId: "alice",
		name: "Mac",
		computerKey: KEY,
	});
	await devices.revokeLocalDevice("alice", first);
	const next = await devices.createLocalDevice({
		userId: "alice",
		name: "Mac",
		computerKey: KEY,
	});
	expect(next).not.toBe(first);
	expect(await count()).toBe(1);
});

it("reusing a computer does not use up the account's limit", async () => {
	for (let index = 0; index < devices.MAX_ACTIVE_DEVICES - 1; index++)
		await devices.createLocalDevice({ userId: "alice", name: `Mac ${index}` });
	const last = await devices.createLocalDevice({
		userId: "alice",
		name: "Last",
		computerKey: KEY,
	});
	expect(
		await devices.createLocalDevice({
			userId: "alice",
			name: "Last",
			computerKey: KEY,
		}),
	).toBe(last);
});

it("renewing binds a computer that has no key yet, once, and leaves another's key alone", async () => {
	const old = await devices.createLocalDevice({ userId: "alice", name: "Old" });
	await devices.bindComputerKey("alice", old, KEY);
	const bound = await db.query<{ computer_key: string }>(
		"select computer_key from local_device where id=$1",
		[old],
	);
	expect(bound.rows[0]?.computer_key).toBe(KEY);
	// A second computer cannot take the same key while the first holds it.
	const second = await devices.createLocalDevice({
		userId: "alice",
		name: "Second",
	});
	await devices.bindComputerKey("alice", second, KEY);
	const none = await db.query<{ computer_key: string | null }>(
		"select computer_key from local_device where id=$1",
		[second],
	);
	expect(none.rows[0]?.computer_key).toBeNull();
	// A key already set is not replaced.
	await devices.bindComputerKey("alice", old, OTHER_KEY);
	const same = await db.query<{ computer_key: string }>(
		"select computer_key from local_device where id=$1",
		[old],
	);
	expect(same.rows[0]?.computer_key).toBe(KEY);
});
