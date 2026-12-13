import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * A project's Y²s on a real Postgres engine (PGlite): one cloud Y² and one
 * Y² per computer, unique by (project, device), each found by place. The
 * migrations are the ones the local-chat tests load, then the one under test.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const devices = await import("./local-devices");
const yMode = await import("./y-mode");

let db: PGlite;
const PROJECT = randomUUID();
const FOLDER = "/Users/alice/code/app";
const { localModelOptions } = await import("#/domain/local-route");
const MODEL = localModelOptions(["openai"])[0]?.id as string;
const MIGRATION =
	"supabase/migrations/20261202120000_y_squared_per_computer.sql";

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.project(id uuid primary key,user_id text,full_name text,y_enabled boolean default true,archived_at timestamptz);
	create table public.agent_session_item(session_id uuid,kind text,item jsonb,position integer);
	create table public.project_repository(project_id uuid,full_name text);
	create table public.workspace(id uuid primary key,user_id text,project_id uuid);
	create table public.agent_session(id uuid primary key default gen_random_uuid(),user_id text,project_id uuid,
	 workspace_id uuid,harness text,title text,status text,items jsonb default '[]',
	 turn_status text,updated_at timestamptz default now(),created_at timestamptz default now(),
	 selected_branch text,working_branch text,parent_session_id uuid,
	 chat_role text,archived_at timestamptz,listed_model_id text);
	create unique index agent_session_one_y2 on public.agent_session(user_id, project_id)
	 where chat_role='y2' and archived_at is null;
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
		"20261203020000_local_first_hub.sql",
	])
		await db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));
	await db.exec(fs.readFileSync(MIGRATION, "utf8"));
	await db.exec(
		fs
			.readFileSync(
				"supabase/migrations/20261212120000_several_super_agents.sql",
				"utf8",
			)
			.replace(/set local [^;]+;/g, ""),
	);
	const workspace = randomUUID();
	await db.query(
		"insert into project(id,user_id,full_name) values($1,'alice','me/app')",
		[PROJECT],
	);
	await db.query(
		"insert into workspace(id,user_id,project_id) values($1,'alice',$2)",
		[workspace, PROJECT],
	);
});
afterEach(() => db.close());

async function laptop(name = "Laptop") {
	const id = await devices.createLocalDevice({ userId: "alice", name });
	await devices.touchLocalDevice("alice", id, {
		running: 0,
		capabilities: {
			providers: ["openai"],
			folders: [{ name: "app", path: FOLDER, repo: "me/app" }],
		},
	});
	return id;
}

const computerY2 = (deviceId: string) =>
	yMode.ensureComputerYSquaredChat({
		userId: "alice",
		projectId: PROJECT,
		deviceId,
		folder: FOLDER,
		modelId: MODEL,
	});

it("the migration is idempotent and replaces the one-per-project index", async () => {
	await db.exec(fs.readFileSync(MIGRATION, "utf8"));
	const indexes = await db.query<{ indexname: string }>(
		"select indexname from pg_indexes where tablename='agent_session' and indexname like 'agent_session_one%' order by 1",
	);
	expect(indexes.rows.map((row) => row.indexname)).toEqual([
		"agent_session_one_cloud_y2",
		"agent_session_one_computer_y2",
	]);
});

it("a project has one cloud Y² and one Y² per computer, never twice", async () => {
	const one = await laptop("One");
	const two = await laptop("Two");
	const cloud = await yMode.ensureYSquaredChat("alice", PROJECT, {
		harnessId: "api",
		modelId: "gpt-6-sol",
	});
	expect(await yMode.ensureYSquaredChat("alice", PROJECT)).toBe(cloud);
	const first = await computerY2(one);
	expect(first).toBeTruthy();
	expect(await computerY2(one)).toBe(first);
	const second = await computerY2(two);
	expect(new Set([cloud, first, second]).size).toBe(3);
	const mode = await yMode.projectYMode("alice", PROJECT);
	expect(mode).toMatchObject({ enabled: true, ySquaredId: cloud });
	expect(mode?.computers).toEqual([
		{ id: first, deviceId: one },
		{ id: second, deviceId: two },
	]);
	expect(yMode.isProjectYSquared(mode, first as string)).toBe(true);
	expect(yMode.isProjectYSquared(mode, randomUUID())).toBe(false);
});

it("a computer's Y² is placed on that computer with a local model and no cloud route", async () => {
	const id = await laptop();
	const y2 = await computerY2(id);
	const row = (
		await db.query(
			"select execution_place,device_id,device_folder,listed_model_id,harness,chat_role from agent_session where id=$1",
			[y2],
		)
	).rows[0];
	expect(row).toMatchObject({
		execution_place: "device",
		device_id: id,
		device_folder: FOLDER,
		listed_model_id: MODEL,
		harness: "api",
		chat_role: "y2",
	});
	expect((await devices.chatPlacement("alice", y2 as string))?.place).toBe(
		"device",
	);
});

it("refuses a computer that is not the user's, revoked, or a project without a workspace", async () => {
	const other = await devices.createLocalDevice({ userId: "bob", name: "Bob" });
	expect(await computerY2(other)).toBeNull();
	const id = await laptop();
	await devices.revokeLocalDevice("alice", id);
	expect(await computerY2(id)).toBeNull();
	const bare = randomUUID();
	await db.query(
		"insert into project(id,user_id,full_name) values($1,'alice','me/bare')",
		[bare],
	);
	const live = await laptop("Live");
	expect(
		await yMode.ensureComputerYSquaredChat({
			userId: "alice",
			projectId: bare,
			deviceId: live,
			folder: FOLDER,
			modelId: MODEL,
		}),
	).toBeNull();
});

it("an archived computer Y² is replaced by a new one for that computer", async () => {
	const id = await laptop();
	const first = await computerY2(id);
	await db.query("update agent_session set archived_at=now() where id=$1", [
		first,
	]);
	const next = await computerY2(id);
	expect(next).not.toBe(first);
});

it("removing a computer never fails on a clash: its Y² keeps its row with no device", async () => {
	const one = await laptop("One");
	const two = await laptop("Two");
	await yMode.ensureYSquaredChat("alice", PROJECT);
	await computerY2(one);
	await computerY2(two);
	await db.query("delete from local_device where id in ($1,$2)", [one, two]);
	const mode = await yMode.projectYMode("alice", PROJECT);
	expect(mode?.computers).toEqual([]);
	expect(mode?.ySquaredId).toBeTruthy();
});

it("the cloud lookups ignore a computer's Y²", async () => {
	const id = await laptop();
	const y2 = await computerY2(id);
	expect(await yMode.projectsMissingYSquared("alice")).toEqual([PROJECT]);
	const cloud = await yMode.ensureYSquaredChat("alice", PROJECT);
	expect(cloud).not.toBe(y2);
	expect(await yMode.projectsMissingYSquared("alice")).toEqual([]);
	expect(await yMode.isYSquaredSession("alice", y2 as string)).toBe(true);
	expect(await yMode.isYSquaredSession("alice", cloud as string)).toBe(true);
});

it("finds the computers that run threads of a project, their folders, last model and repositories", async () => {
	const id = await laptop();
	const thread = randomUUID();
	await db.query(
		`insert into agent_session(id,user_id,project_id,execution_place,device_id,device_folder,listed_model_id)
		 values($1,'alice',$2,'device',$3,$4,$5)`,
		[thread, PROJECT, id, FOLDER, MODEL],
	);
	const found = await devices.projectComputers("alice", PROJECT);
	expect(found).toEqual([
		expect.objectContaining({ deviceId: id, name: "Laptop", folder: FOLDER }),
	]);
	expect(await devices.lastLocalModel("alice", id)).toBe(MODEL);
	expect(await devices.projectThreadFolder("alice", PROJECT, id)).toBe(FOLDER);
	expect(await devices.projectRepositoryNames("alice", PROJECT)).toEqual([
		"me/app",
	]);
	expect([
		...(await devices.deviceChatIds("alice", id, [thread, randomUUID()])),
	]).toEqual([thread]);
	expect((await devices.newestOnlineComputer("alice"))?.deviceId).toBe(id);
	await devices.revokeLocalDevice("alice", id);
	expect(await devices.projectComputers("alice", PROJECT)).toEqual([]);
	expect(await devices.newestOnlineComputer("alice")).toBeNull();
});

it("a cloud thread that has run is what lists the cloud Y² beside a computer's", async () => {
	expect(await yMode.projectHasCloudThread("alice", PROJECT)).toBe(false);
	const thread = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id) values($1,'alice',$2)",
		[thread, PROJECT],
	);
	expect(await yMode.projectHasCloudThread("alice", PROJECT)).toBe(false);
	await db.query(
		"insert into api_turn(id,session_id,user_id,state) values($1,$2,'alice','completed')",
		[randomUUID(), thread],
	);
	expect(await yMode.projectHasCloudThread("alice", PROJECT)).toBe(true);
});

it("a Y² never moves: the generic moves refuse it", async () => {
	const id = await laptop();
	const cloud = (await yMode.ensureYSquaredChat("alice", PROJECT)) as string;
	await expect(
		devices.moveChatToDevice({
			userId: "alice",
			sessionId: cloud,
			deviceId: id,
			folder: FOLDER,
		}),
	).rejects.toMatchObject({ code: "not_found" });
	expect(
		await devices.placeNewChatOnDevice({
			userId: "alice",
			sessionId: cloud,
			deviceId: id,
			folder: FOLDER,
		}),
	).toBe(false);
	const y2 = (await computerY2(id)) as string;
	expect(await devices.placeChatInCloud("alice", y2)).toBe(false);
	await expect(
		devices.placeChatOnDevice({
			userId: "alice",
			sessionId: cloud,
			deviceId: id,
			folder: FOLDER,
		}),
	).rejects.toThrow();
});
