import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The local-chat SQL on a real Postgres engine (PGlite): the migration as
 * written (supabase/migrations/20261121200000_local_devices.sql) over the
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
const remoteStarts = await import("#/domain/remote-starts");
const { trainingEligibleAtTurnStart } = await import("./training-consent");

let db: PGlite;
const chat = randomUUID();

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
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261121200000_local_devices.sql",
			"utf8",
		),
	);
	// The listing reads what a computer reports (a later migration).
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261130110000_local_device_capabilities.sql",
			"utf8",
		),
	);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261202130000_local_device_remote_starts.sql",
			"utf8",
		),
	);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261203020000_local_first_hub.sql",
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
});
afterEach(() => db.close());

it("caps the computers one account holds, so pairing cannot be repeated without end", async () => {
	for (let index = 0; index < devices.MAX_ACTIVE_DEVICES; index++)
		expect(
			await devices.createLocalDevice({
				userId: "alice",
				name: `Mac ${index}`,
			}),
		).toEqual(expect.any(String));
	await expect(
		devices.createLocalDevice({ userId: "alice", name: "One too many" }),
	).rejects.toBeInstanceOf(devices.LocalDeviceLimit);
	// Another account is not held back, and removing one makes room.
	expect(
		await devices.createLocalDevice({ userId: "bob", name: "Mac" }),
	).toEqual(expect.any(String));
	const [first] = await devices.listLocalDevices("alice");
	await devices.revokeLocalDevice("alice", first?.id ?? "");
	expect(
		await devices.createLocalDevice({ userId: "alice", name: "Again" }),
	).toEqual(expect.any(String));
});

it("never makes a chat that runs on a computer, or ever did, eligible for training", async () => {
	await db.exec(`create table public.training_consent(user_id text primary key,enabled boolean);
	create table public.project(id text primary key,training_excluded boolean default false);
	insert into training_consent values ('alice',true); insert into project(id) values ('p1');`);
	const eligible = async () =>
		(
			await db.query<{ eligible: boolean }>(
				`select ${trainingEligibleAtTurnStart("$1", "$2")} as eligible`,
				["alice", chat],
			)
		).rows[0]?.eligible;
	// A cloud chat of a user who opted in.
	expect(await eligible()).toBe(true);
	// Placed on a computer: never, though the user opted in.
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
		platform: "darwin",
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	expect(await eligible()).toBe(false);
	// It ran there, then moved to the cloud: its history came from the computer.
	await queueTurn(laptop);
	await db.query("update api_turn set state='completed' where session_id=$1", [
		chat,
	]);
	expect(await devices.placeChatInCloud("alice", chat)).toBe(true);
	expect(await eligible()).toBe(false);
});

it("places a chat opened ahead of its first message, never one that already ran", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	const place = (userId = "alice") =>
		devices.placeNewChatOnDevice({
			userId,
			sessionId: chat,
			deviceId: laptop,
			folder: "/Users/alice/code/app",
		});
	// Someone else's chat, or a computer that is not theirs: nothing moves.
	expect(await place("bob")).toBe(false);
	// A cloud chat that already ran a turn keeps its place.
	await db.query(
		"insert into api_turn(id,session_id,user_id,state) values($1,$2,'alice','completed')",
		[randomUUID(), chat],
	);
	expect(await place()).toBe(false);
	expect((await devices.chatPlacement("alice", chat))?.place).toBe("cloud");
	// An empty chat moves to the computer and folder chosen.
	await db.query("delete from api_turn where session_id=$1", [chat]);
	expect(await place()).toBe(true);
	expect(await devices.chatPlacement("alice", chat)).toEqual({
		place: "device",
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
});

it("recovers a chat a failed first local send left in the cloud, and nothing that really ran", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	const place = () =>
		devices.placeNewChatOnDevice({
			userId: "alice",
			sessionId: chat,
			deviceId: laptop,
			folder: "/Users/alice/code/app",
		});
	const local = 'local:{"provider":"openai"}';
	const turn = (
		state: string,
		revision: string,
		executor = "durable-object",
	) => {
		const id = randomUUID();
		return db
			.query(
				"insert into api_turn(id,session_id,user_id,state,executor,connection_revision) values($1,$2,'alice',$3,$4,$5)",
				[id, chat, state, executor, revision],
			)
			.then(() => id);
	};
	const states = async () =>
		(
			await db.query<{ state: string }>(
				"select state from api_turn where session_id=$1 order by state",
				[chat],
			)
		).rows.map((row) => row.state);
	// A cloud model's queued turn is real work: the chat stays in the cloud.
	const cloudTurn = await turn("queued", "rev-1");
	expect(await place()).toBe(false);
	expect(await states()).toEqual(["queued"]);
	await db.query("delete from api_turn where id=$1", [cloudTurn]);
	// A local model's turn that was queued for an object (it can never run
	// there): the chat moves to the computer and the stale turn is cancelled.
	await db.query("update agent_session set turn_status='running' where id=$1", [
		chat,
	]);
	await turn("queued", local);
	await turn("failed", local);
	expect(await place()).toBe(true);
	expect(await states()).toEqual(["cancelled", "failed"]);
	expect(await devices.chatPlacement("alice", chat)).toMatchObject({
		place: "device",
		deviceId: laptop,
	});
	const status = await db.query<{ turn_status: string }>(
		"select turn_status from agent_session where id=$1",
		[chat],
	);
	expect(status.rows[0]?.turn_status).toBe("idle");
	// A retry after a failed first device turn: already on the computer.
	await db.query(
		"update agent_session set execution_place='cloud',device_id=null where id=$1",
		[chat],
	);
	await db.query("update api_turn set state='completed' where state='failed'");
	expect(await place()).toBe(false);
});

it("moves a local chat to the cloud on the branch its computer pushed", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	const branch = `ytimesy/local-${chat.slice(0, 8)}`;
	expect(await devices.placeChatInCloud("alice", chat, branch)).toBe(true);
	const row = (
		await db.query<{
			execution_place: string;
			working_branch: string;
			selected_branch: string;
		}>(
			"select execution_place,working_branch,selected_branch from agent_session where id=$1",
			[chat],
		)
	).rows[0];
	expect(row).toEqual({
		execution_place: "cloud",
		working_branch: branch,
		selected_branch: branch,
	});
});

it("puts a local chat's helper on the same computer and folder, and leaves a cloud chat's in the cloud", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	const helper = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,parent_session_id) values($1,'alice','p1',$2)",
		[helper, chat],
	);
	// Someone else cannot attach a helper to this chat's computer.
	expect(await devices.inheritDevicePlacement("bob", helper, chat)).toBe(false);
	expect(await devices.inheritDevicePlacement("alice", helper, chat)).toBe(
		true,
	);
	expect(await devices.chatPlacement("alice", helper)).toEqual({
		place: "device",
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	// A cloud chat's helper stays in the cloud.
	const cloudChat = randomUUID();
	const cloudHelper = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id) values($1,'alice','p1')",
		[cloudChat],
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id,parent_session_id) values($1,'alice','p1',$2)",
		[cloudHelper, cloudChat],
	);
	expect(
		await devices.inheritDevicePlacement("alice", cloudHelper, cloudChat),
	).toBe(false);
	expect((await devices.chatPlacement("alice", cloudHelper))?.place).toBe(
		"cloud",
	);
});

it("puts a side chat on its parent's computer and folder, keeps it out of training, and follows the parent back to the cloud", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	const side = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,parent_session_id) values($1,'alice','p1',$2)",
		[side, chat],
	);
	// A cloud parent leaves its side chat in the cloud.
	expect(await devices.followParentPlacement("alice", side, chat)).toBe(false);
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	// Someone else cannot move it.
	expect(await devices.followParentPlacement("bob", side, chat)).toBe(false);
	expect(await devices.followParentPlacement("alice", side, chat)).toBe(true);
	expect(await devices.chatPlacement("alice", side)).toEqual({
		place: "device",
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	// Already there: nothing to do.
	expect(await devices.followParentPlacement("alice", side, chat)).toBe(false);
	// Never eligible for training, though the user opted in.
	await db.exec(`create table public.training_consent(user_id text primary key,enabled boolean);
	create table public.project(id text primary key,training_excluded boolean default false);
	insert into training_consent values ('alice',true); insert into project(id) values ('p1');`);
	const eligible = await db.query<{ eligible: boolean }>(
		`select ${trainingEligibleAtTurnStart("$1", "$2")} as eligible`,
		["alice", side],
	);
	expect(eligible.rows[0]?.eligible).toBe(false);
	// A running side turn stays where it is; the parent moving back is followed after.
	await db.query("update agent_session set turn_status='running' where id=$1", [
		side,
	]);
	await db.query(
		"update agent_session set execution_place='cloud',device_id=null where id=$1",
		[chat],
	);
	expect(await devices.followParentPlacement("alice", side, chat)).toBe(false);
	await db.query("update agent_session set turn_status='idle' where id=$1", [
		side,
	]);
	expect(await devices.followParentPlacement("alice", side, chat)).toBe(true);
	expect((await devices.chatPlacement("alice", side))?.place).toBe("cloud");
});

it("names the chats that are local for privacy: on a computer now, or once ran there", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Mac",
	});
	const moved = randomUUID();
	const cloudOnly = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id) values($1,'alice','p1'),($2,'alice','p1')",
		[moved, cloudOnly],
	);
	expect(await devices.localChatIds("alice", [chat, moved, cloudOnly])).toEqual(
		new Set(),
	);
	await devices.placeChatOnDevice({
		userId: "alice",
		sessionId: chat,
		deviceId: laptop,
		folder: "/Users/alice/code/app",
	});
	// A chat that ran a turn on a computer stays local after it moved to the cloud.
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,executor,device_id) values($1,$2,'alice','completed','device',$3)",
		[randomUUID(), moved, laptop],
	);
	expect(await devices.localChatIds("alice", [chat, moved, cloudOnly])).toEqual(
		new Set([chat, moved]),
	);
	// Another account's ids are never reported.
	expect(await devices.localChatIds("bob", [chat, moved])).toEqual(new Set());
	expect(await devices.localChatIds("alice", [])).toEqual(new Set());

	// The same question the other way round, for one project: what may be read.
	const elsewhere = randomUUID();
	const bobs = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id) values($1,'alice','p2'),($2,'bob','p1')",
		[elsewhere, bobs],
	);
	const all = [chat, moved, cloudOnly, elsewhere, bobs, randomUUID()];
	expect(await devices.cloudThreadIds("alice", "p1", all)).toEqual([cloudOnly]);
	expect(await devices.cloudThreadIds("alice", "p2", all)).toEqual([elsewhere]);
	expect(await devices.cloudThreadIds("bob", "p1", all)).toEqual([bobs]);
	expect(await devices.cloudThreadIds("alice", "p1", [])).toEqual([]);
});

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

/** A cloud chat of a project on acme/demo-app, with its work pushed on a branch. */
async function cloudWorld() {
	await db.exec(`create table public.project(id text primary key,full_name text,training_excluded boolean default false);
	create table public.agent_session_item(session_id uuid,position integer,kind text,item jsonb);
	create table public.training_consent(user_id text primary key,enabled boolean);
	insert into project(id,full_name) values ('p1','acme/demo-app');
	insert into training_consent values ('alice',true);`);
	await db.query(
		"update agent_session set working_branch='ytimesy/fix-bug',turn_status='idle' where id=$1",
		[chat],
	);
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	await devices.touchLocalDevice("alice", laptop, {
		running: 0,
		capabilities: {
			providers: ["openai"],
			folders: [
				{
					name: "demo-app",
					path: "/Users/alice/demo-app",
					repo: "acme/demo-app",
				},
				{ name: "other", path: "/Users/alice/other", repo: "acme/other" },
			],
		},
	});
	return laptop;
}

const moveOf = (deviceId: string, over: Record<string, unknown> = {}) =>
	devices.moveChatToDevice({
		userId: "alice",
		sessionId: chat,
		deviceId,
		folder: "/Users/alice/demo-app",
		...over,
	});

it("moves a cloud chat to a computer: placement, privacy, and what the computer must fetch", async () => {
	const laptop = await cloudWorld();
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,training_eligible) values($1,$2,'alice','completed',true)",
		[randomUUID(), chat],
	);
	expect(await moveOf(laptop)).toEqual({ branch: "ytimesy/fix-bug" });
	expect(await devices.chatPlacement("alice", chat)).toEqual({
		place: "device",
		deviceId: laptop,
		folder: "/Users/alice/demo-app",
	});
	expect(await devices.deviceAdoptBranch("alice", chat)).toBe(
		"ytimesy/fix-bug",
	);
	// Never training data from now on, and the turns it stored before are withdrawn.
	const { trainingEligibleAtTurnStart } = await import("./training-consent");
	const eligible = (
		await db.query<{ eligible: boolean }>(
			`select ${trainingEligibleAtTurnStart("$1", "$2")} as eligible`,
			["alice", chat],
		)
	).rows[0]?.eligible;
	expect(eligible).toBe(false);
	const stored = await db.query<{ training_eligible: boolean }>(
		"select training_eligible from api_turn where session_id=$1",
		[chat],
	);
	expect(stored.rows.every((row) => !row.training_eligible)).toBe(true);
	// The computer made the worktree: nothing left to fetch.
	await devices.clearDeviceAdoptBranch("alice", chat);
	expect(await devices.deviceAdoptBranch("alice", chat)).toBeNull();
});

it("leaves nothing to fetch when the app on that computer already made the worktree", async () => {
	const laptop = await cloudWorld();
	await moveOf(laptop, { adopted: true });
	expect(await devices.deviceAdoptBranch("alice", chat)).toBeNull();
});

it("refuses to move a cloud chat while a turn runs or is queued", async () => {
	const laptop = await cloudWorld();
	await db.query("update agent_session set turn_status='running' where id=$1", [
		chat,
	]);
	await expect(moveOf(laptop)).rejects.toMatchObject({ code: "running" });
	await db.query("update agent_session set turn_status='idle' where id=$1", [
		chat,
	]);
	await db.query(
		"insert into api_turn(id,session_id,user_id,state) values($1,$2,'alice','queued')",
		[randomUUID(), chat],
	);
	await expect(moveOf(laptop)).rejects.toMatchObject({ code: "running" });
	expect((await devices.chatPlacement("alice", chat))?.place).toBe("cloud");
});

it("refuses a chat whose work is not pushed, or that has no branch", async () => {
	const laptop = await cloudWorld();
	await db.query(
		`insert into agent_session_item values($1,1,'notice',
		 '{"message":"Changes are committed in this chat but were not pushed: it works directly on main"}')`,
		[chat],
	);
	await expect(moveOf(laptop)).rejects.toMatchObject({ code: "not_pushed" });
	// A later opened pull request means it was pushed after that.
	await db.query(
		`insert into agent_session_item values($1,2,'notice','{"pullRequest":{"state":"opened"}}')`,
		[chat],
	);
	await expect(moveOf(laptop)).resolves.toEqual({ branch: "ytimesy/fix-bug" });
	await db.query(
		"update agent_session set execution_place='cloud',device_id=null,device_folder=null,working_branch=null where id=$1",
		[chat],
	);
	await expect(moveOf(laptop)).rejects.toMatchObject({ code: "no_branch" });
});

it("refuses the wrong computer: not the user's, offline, or without the project's folder", async () => {
	const laptop = await cloudWorld();
	const bobs = await devices.createLocalDevice({ userId: "bob", name: "Bob" });
	await expect(moveOf(bobs)).rejects.toMatchObject({ code: "no_device" });
	await expect(
		moveOf(laptop, { folder: "/Users/alice/other" }),
	).rejects.toMatchObject({ code: "no_folder" });
	await expect(
		moveOf(laptop, { folder: "/Users/alice/not-offered" }),
	).rejects.toMatchObject({ code: "no_folder" });
	await expect(
		moveOf(laptop, { now: Date.now() + 10 * 60_000 }),
	).rejects.toMatchObject({ code: "offline" });
	expect((await devices.chatPlacement("alice", chat))?.place).toBe("cloud");
});

it("refuses a chat that is already on a computer, and one that is not the user's", async () => {
	const laptop = await cloudWorld();
	await moveOf(laptop);
	await expect(moveOf(laptop)).rejects.toMatchObject({ code: "not_cloud" });
	await expect(
		devices.moveChatToDevice({
			userId: "bob",
			sessionId: chat,
			deviceId: laptop,
			folder: "/Users/alice/demo-app",
		}),
	).rejects.toMatchObject({ code: "not_found" });
});

it("moving back to the cloud clears what the computer was to fetch", async () => {
	const laptop = await cloudWorld();
	await moveOf(laptop);
	expect(await devices.placeChatInCloud("alice", chat, "ytimesy/local-x")).toBe(
		true,
	);
	expect(await devices.deviceAdoptBranch("alice", chat)).toBeNull();
});

it("remote starts are off for a new computer, and for one paired before the setting existed", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	expect((await devices.listLocalDevices("alice"))[0]?.remote_starts).toBe(
		false,
	);
	expect(await devices.deviceRemoteAccess("alice", laptop)).toEqual({
		starts: false,
		reads: true,
	});
	// A database from before the migration: its paired computer takes the default.
	const old = new PGlite();
	await old.exec(`create table public.local_device(id uuid primary key,user_id text);
	insert into local_device values ('${laptop}','alice');`);
	await old.exec(
		fs.readFileSync(
			"supabase/migrations/20261202130000_local_device_remote_starts.sql",
			"utf8",
		),
	);
	expect(
		(await old.query("select remote_starts from local_device")).rows,
	).toEqual([{ remote_starts: false }]);
	await old.close();
});

it("turns remote starts on and off only for the owner's live computer", async () => {
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	expect(await devices.setDeviceRemoteStarts("bob", laptop, true)).toBe(false);
	expect(await devices.setDeviceRemoteStarts("alice", laptop, true)).toBe(true);
	expect(await devices.deviceRemoteAccess("alice", laptop)).toEqual({
		starts: true,
		reads: true,
	});
	expect(await devices.deviceRemoteAccess("bob", laptop)).toBeNull();
	await devices.revokeLocalDevice("alice", laptop);
	expect(await devices.setDeviceRemoteStarts("alice", laptop, false)).toBe(
		false,
	);
	expect(await devices.deviceRemoteAccess("alice", laptop)).toBeNull();
	// A removed computer is told apart from one that never existed.
	expect(await devices.localDeviceRevoked("alice", laptop)).toBe(true);
	expect(await devices.localDeviceRevoked("bob", laptop)).toBe(false);
	expect(
		await devices.localDeviceRevoked(
			"alice",
			"99999999-9999-4999-8999-999999999999",
		),
	).toBe(false);
});

it("a new chat for a computer from another device needs its remote starts on", async () => {
	const { withCallerDevice } = await import("./caller-device");
	const laptop = await devices.createLocalDevice({
		userId: "alice",
		name: "Laptop",
	});
	const place = { deviceId: laptop, folder: "/Users/alice/demo-app" };
	const model = "local/openai/gpt-6";
	const attempt = (caller: string | null | undefined) =>
		withCallerDevice(caller, () =>
			devices.assertLocalPlaceAllowed("alice", place, model),
		);
	await expect(attempt(null)).rejects.toThrow(/other devices/);
	await expect(attempt("99999999-9999-4999-8999-999999999999")).rejects.toThrow(
		/other devices/,
	);
	// The app on that computer, and work with no request, are not remote.
	await expect(attempt(laptop)).resolves.toBeUndefined();
	await expect(attempt(undefined)).resolves.toBeUndefined();
	await devices.setDeviceRemoteStarts("alice", laptop, true);
	await expect(attempt(null)).resolves.toBeUndefined();
});

describe("whether a chat is an existing chat on a computer (the fork-origin marker)", () => {
	const { FORK_ORIGIN_REQUEST_ID } = remoteStarts;
	/** The marker as conversation-recovery.ts writes it, in the fork's own transaction. */
	const markFork = (id: string) =>
		db.query(
			`insert into agent_task_command_receipt(parent_session_id,request_id,status,response,completed_at)
			 values($1,$2,'done','{}'::jsonb,now())`,
			[id, FORK_ORIGIN_REQUEST_ID],
		);
	const existing = (deviceId: string, user = "alice", id = chat) =>
		devices.chatIsExistingOnDevice(user, id, deviceId);
	async function onLaptop() {
		const laptop = await devices.createLocalDevice({
			userId: "alice",
			name: "Laptop",
		});
		await devices.placeChatOnDevice({
			userId: "alice",
			sessionId: chat,
			deviceId: laptop,
			folder: "/Users/alice/code/app",
		});
		return laptop;
	}

	it("is true for a top-level chat on that computer when no fork marker is present", async () => {
		const laptop = await onLaptop();
		expect(await existing(laptop)).toBe(true);
		const { rows } = await db.query<{ n: number }>(
			"select count(*)::int as n from agent_task_command_receipt where parent_session_id=$1 and request_id=$2",
			[chat, FORK_ORIGIN_REQUEST_ID],
		);
		expect(rows[0]?.n).toBe(0);
	});

	it("is false for a fork, because its marker is present, though it sits on the computer", async () => {
		const laptop = await onLaptop();
		await markFork(chat);
		expect(await existing(laptop)).toBe(false);
		// Another request id on the same chat is not the fork marker.
		await db.query("delete from agent_task_command_receipt");
		await db.query(
			"insert into agent_task_command_receipt(parent_session_id,request_id,status,response,completed_at) values($1,'other','done','{}',now())",
			[chat],
		);
		expect(await existing(laptop)).toBe(true);
	});

	it("is false for a cloud chat, another computer, another user, a missing chat, a child chat and a Y2", async () => {
		const laptop = await onLaptop();
		expect(await existing(laptop, "bob")).toBe(false);
		expect(await existing(laptop, "alice", randomUUID())).toBe(false);
		const desktop = await devices.createLocalDevice({
			userId: "alice",
			name: "Desktop",
		});
		expect(await existing(desktop)).toBe(false);
		await db.query(
			"update agent_session set parent_session_id=$2 where id=$1",
			[chat, randomUUID()],
		);
		expect(await existing(laptop)).toBe(false);
		await db.query(
			"update agent_session set parent_session_id=null,chat_role='y2' where id=$1",
			[chat],
		);
		expect(await existing(laptop)).toBe(false);
		await db.query(
			"update agent_session set chat_role=null,execution_place='cloud',device_id=null where id=$1",
			[chat],
		);
		expect(await existing(laptop)).toBe(false);
	});
});

it("names the computer of a chat only while it is closed to other devices, and only to its owner", async () => {
	const laptop = await cloudWorld();
	await devices.setDeviceRemoteReads("alice", laptop, false);
	// In the cloud: the setting of a computer has no say.
	expect(await devices.chatComputerClosed("alice", chat)).toBeNull();
	await moveOf(laptop);
	expect(await devices.chatComputerClosed("alice", chat)).toBe(laptop);
	expect(await devices.chatComputerClosed("bob", chat)).toBeNull();
	await devices.setDeviceRemoteReads("alice", laptop, true);
	expect(await devices.chatComputerClosed("alice", chat)).toBeNull();
});
