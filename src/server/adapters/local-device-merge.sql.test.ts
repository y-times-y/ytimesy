import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * Merging a duplicate computer into the one the person keeps: its chats and
 * computer Super agent move over, an empty duplicate Super agent is archived,
 * two Super agents that both hold history stop the whole merge, nothing is
 * deleted, and the default is a dry run that changes nothing. On PGlite.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({
	// A pool-like handle over the one PGlite connection: query and connect.
	database: () => {
		const db = holder.db as {
			query: (sql: string, values?: unknown[]) => Promise<unknown>;
		};
		return {
			query: (sql: string, values?: unknown[]) => db.query(sql, values),
			connect: async () => ({
				query: (sql: string, values?: unknown[]) => db.query(sql, values),
				release: () => undefined,
			}),
		};
	},
}));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: async () => {},
}));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));

const merge = await import("./local-device-merge");
const devices = await import("./local-devices");

let db: PGlite;
let keep: string;
let old: string;

const chat = async (
	device: string,
	over: {
		role?: string | null;
		project?: string;
		itemsRev?: number;
		archived?: boolean;
	} = {},
) => {
	const id = randomUUID();
	await db.query(
		`insert into agent_session(id,user_id,project_id,chat_role,execution_place,device_id,device_folder,items_rev,archived_at)
		 values($1,'alice',$2,$3,'device',$4,'/work/app',$5,${over.archived ? "now()" : "null"})`,
		[id, over.project ?? "p1", over.role ?? null, device, over.itemsRev ?? 0],
	);
	return id;
};
const rowOf = async (id: string) =>
	(
		await db.query<{
			device_id: string | null;
			archived: boolean;
		}>(
			"select device_id, archived_at is not null archived from agent_session where id=$1",
			[id],
		)
	).rows[0];
const active = async () =>
	(
		await db.query<{ id: string }>(
			"select id from local_device where user_id='alice' and revoked_at is null",
		)
	).rows.map((row) => row.id);

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(content_home text not null default 'account', id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid,chat_role text,archived_at timestamptz,items_rev integer not null default 0);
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
		await db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));
	await db.exec(`create unique index agent_session_one_computer_y2
	  on public.agent_session(user_id, project_id, device_id)
	  where chat_role = 'y2' and archived_at is null and device_id is not null;`);
	old = await devices.createLocalDevice({ userId: "alice", name: "Het.local" });
	keep = await devices.createLocalDevice({
		userId: "alice",
		name: "Het.local",
	});
});
afterEach(() => db.close());

it("the sidebar leaves out the Super agent of a computer the person removed, and nothing else", async () => {
	const { NOT_REMOVED_COMPUTER_Y_SQUARED_SQL } = await import(
		"./local-chat-visibility"
	);
	const shown = async () =>
		(
			await db.query<{ id: string }>(
				`select s.id from agent_session s where ${NOT_REMOVED_COMPUTER_Y_SQUARED_SQL}`,
			)
		).rows.map((row) => row.id);
	const y2 = await chat(old, { role: "y2", project: "p1" });
	const thread = await chat(old, { project: "p1" });
	const other = await chat(keep, { role: "y2", project: "p2" });
	expect(await shown()).toEqual(expect.arrayContaining([y2, thread, other]));
	await devices.revokeLocalDevice("alice", old);
	const after = await shown();
	expect(after).not.toContain(y2);
	// Its ordinary chats and the other computer's Super agent are untouched.
	expect(after).toEqual(expect.arrayContaining([thread, other]));
});

it("lists computers of one account that look the same, to choose from", async () => {
	await devices.createLocalDevice({ userId: "alice", name: "Other Mac" });
	const groups = await merge.findDuplicateComputers("alice");
	expect(groups).toHaveLength(1);
	expect(groups[0]?.computers.map((c) => c.id).sort()).toEqual(
		[old, keep].sort(),
	);
});

it("a dry run (the default) says what would happen and changes nothing", async () => {
	const y2 = await chat(old, { role: "y2", itemsRev: 4 });
	const thread = await chat(old);
	const plan = await merge.mergeComputers("alice", {
		keepDeviceId: keep,
		retireDeviceId: old,
	});
	expect(plan.dryRun).toBe(true);
	expect([...plan.moved].sort()).toEqual([y2, thread].sort());
	expect(plan.conflicts).toEqual([]);
	expect((await rowOf(y2))?.device_id).toBe(old);
	expect(await active()).toContain(old);
});

it("moves the chats and the computer Super agent to the kept computer and retires the old one", async () => {
	const y2 = await chat(old, { role: "y2", itemsRev: 4 });
	const thread = await chat(old);
	const plan = await merge.mergeComputers("alice", {
		keepDeviceId: keep,
		retireDeviceId: old,
		dryRun: false,
	});
	expect(plan.applied).toBe(true);
	expect((await rowOf(y2))?.device_id).toBe(keep);
	expect((await rowOf(thread))?.device_id).toBe(keep);
	expect(await active()).toEqual([keep]);
});

it("archives an empty duplicate Super agent instead of deleting it, and keeps the one with history", async () => {
	const withHistory = await chat(old, { role: "y2", itemsRev: 7 });
	const empty = await chat(keep, { role: "y2", itemsRev: 0 });
	const plan = await merge.mergeComputers("alice", {
		keepDeviceId: keep,
		retireDeviceId: old,
		dryRun: false,
	});
	expect(plan.archived).toEqual([empty]);
	expect(await rowOf(empty)).toEqual({ device_id: keep, archived: true });
	expect(await rowOf(withHistory)).toEqual({
		device_id: keep,
		archived: false,
	});
});

it("when the retiring computer's Super agent is the empty one, it is archived and the kept one stays", async () => {
	const kept = await chat(keep, { role: "y2", itemsRev: 3 });
	const empty = await chat(old, { role: "y2", itemsRev: 0 });
	const plan = await merge.mergeComputers("alice", {
		keepDeviceId: keep,
		retireDeviceId: old,
		dryRun: false,
	});
	expect(plan.archived).toEqual([empty]);
	expect((await rowOf(kept))?.archived).toBe(false);
	expect(await active()).toEqual([keep]);
});

it("two Super agents that both hold history stop the whole merge and change nothing", async () => {
	const a = await chat(old, { role: "y2", itemsRev: 5 });
	const b = await chat(keep, { role: "y2", itemsRev: 2 });
	const thread = await chat(old);
	const plan = await merge.mergeComputers("alice", {
		keepDeviceId: keep,
		retireDeviceId: old,
		dryRun: false,
	});
	expect(plan.applied).toBe(false);
	expect(plan.conflicts).toEqual([
		expect.objectContaining({
			project: "p1",
			chats: expect.arrayContaining([a, b]),
		}),
	]);
	expect((await rowOf(a))?.device_id).toBe(old);
	expect((await rowOf(thread))?.device_id).toBe(old);
	expect(await active()).toContain(old);
});

it("refuses to merge a computer into itself, into another account's, or into a removed one", async () => {
	await expect(
		merge.mergeComputers("alice", {
			keepDeviceId: keep,
			retireDeviceId: keep,
			dryRun: false,
		}),
	).rejects.toThrow(/same/i);
	const bob = await devices.createLocalDevice({
		userId: "bob",
		name: "Het.local",
	});
	await expect(
		merge.mergeComputers("alice", {
			keepDeviceId: bob,
			retireDeviceId: old,
			dryRun: false,
		}),
	).rejects.toThrow(/not.*yours|active/i);
	await devices.revokeLocalDevice("alice", keep);
	await expect(
		merge.mergeComputers("alice", {
			keepDeviceId: keep,
			retireDeviceId: old,
			dryRun: false,
		}),
	).rejects.toThrow(/active/i);
});
