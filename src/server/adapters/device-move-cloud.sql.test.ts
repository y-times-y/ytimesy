import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOVED_TO_COMPUTER } from "#/domain/moved-to-computer";

/**
 * The SQL of moving a local-only chat to the cloud, on a real Postgres engine
 * (PGlite) with the migration as written (20261208000000_device_move_staging):
 * the history is staged where nothing reads it, the commit makes the chat whole
 * in one transaction, and anything short of that leaves nothing behind.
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

const move = await import("./device-move-cloud");
const archive = await import("./archive");
const storage = await import("./freestyle/storage-retention");

let db: PGlite;
const chat = randomUUID();
const moveId = randomUUID();
const user = (id: string, text: string) => ({ kind: "userMessage", id, text });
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
	create role anon; create role authenticated;
	create table public.auth_user(id text primary key);
	insert into auth_user values ('alice'),('bob');
	create table project(id uuid primary key,user_id text,full_name text,name text,archived_at timestamptz);
	create table agent_session(id uuid primary key,user_id text,project_id uuid,workspace_id uuid,
	 harness text,title text not null default 'New session',status text,turn_status text default 'idle',
	 execution_place text not null default 'cloud',selected_branch text,working_branch text,
	 machine_provider text,items_rev bigint not null default 0,parent_session_id uuid,
	 items_len integer default 0,items_base integer,updated_at timestamptz,
	 device_id uuid,device_folder text,device_adopt_branch text,archived_at timestamptz,
	 machine_released_at timestamptz,provider_ref text,chat_role text,super_agent_name text,
	 created_at timestamptz default now(),items jsonb default '[]');
	create table workspace_retention(vm_id text,phase text);
	create table session_checkpoint_failure(session_id uuid,retry_after timestamptz);
	create table project_repository(project_id uuid,full_name text,position integer);
	create table infrastructure_vm_admission(slug text primary key,vm_id text);
	create table session_checkpoint(session_id uuid,executor_id text,created_at timestamptz default now());
	create table workspace(id uuid primary key,user_id text,provider_ref text);
	create table environment_build(id uuid primary key,workspace_id uuid,provider_ref text,provider_released_at timestamptz,status text);
	create table api_turn_message(turn_id uuid);
	create table api_turn(executor text,id uuid primary key,session_id uuid,state text,messages jsonb,messages_cut integer,created_at timestamptz default now());
	create table local_device(id uuid primary key,user_id text,revoked_at timestamptz);
	create table agent_peer_inbox(recipient_id uuid,accepted boolean);
	create table agent_session_item(session_id uuid not null references agent_session(id) on delete cascade,
	 position integer not null,kind text,item_id text,starts_turn boolean not null,item jsonb not null,
	 rev bigint not null default 0,primary key(session_id,position));
	create function agent_session_item_starts_turn(it jsonb) returns boolean language sql immutable as $$
	 select coalesce(it->>'kind'='userMessage',false) $$;`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261208000000_device_move_staging.sql",
			"utf8",
		),
	);
});

const project = "11111111-1111-4111-8111-111111111111";
const workspace = "22222222-2222-4222-8222-222222222222";
const base = {
	userId: "alice",
	moveId,
	chatId: chat,
	projectId: project,
	workspaceId: workspace,
	branch: "ytimesy/local-1",
	title: "Fix the redirect",
};

const staged = async () =>
	Number(
		(
			await db.query<{ n: string }>(
				"select count(*)::text n from device_move_staging",
			)
		).rows[0]?.n,
	);
const chatsOf = async () =>
	(await db.query<{ id: string }>("select id from agent_session")).rows;

it("stages pieces where no chat or item exists, and a repeat rewrites rather than doubles", async () => {
	const pieces = [user("u1", "hi"), agent("a1", "hello")];
	expect(
		await move.stageMoveItems({
			userId: "alice",
			moveId,
			chatId: chat,
			from: 0,
			items: pieces,
		}),
	).toBe(2);
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: pieces,
	});
	expect(await staged()).toBe(2);
	expect(await chatsOf()).toEqual([]);
	expect((await db.query("select 1 from agent_session_item")).rows.length).toBe(
		0,
	);
});

it("commits the chat whole, with the computer's chat id, its branch and its items in order", async () => {
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "hi"), agent("a1", "hello")],
	});
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 2,
		items: [user("u2", "again")],
	});
	expect(await move.commitMove({ ...base, count: 3 })).toEqual({ ok: true });
	const row = (
		await db.query<{
			id: string;
			user_id: string;
			execution_place: string;
			working_branch: string;
			title: string;
			project_id: string;
		}>("select * from agent_session")
	).rows;
	expect(row).toHaveLength(1);
	expect(row[0]).toMatchObject({
		id: chat,
		user_id: "alice",
		execution_place: "cloud",
		working_branch: "ytimesy/local-1",
		title: "Fix the redirect",
		project_id: project,
	});
	const items = (
		await db.query<{ position: number; item_id: string; starts_turn: boolean }>(
			"select position,item_id,starts_turn from agent_session_item order by position",
		)
	).rows;
	expect(items.map((i) => [i.position, i.item_id, i.starts_turn])).toEqual([
		[0, "u1", true],
		[1, "a1", false],
		[2, "u2", true],
	]);
	// The staged copy is gone: nothing of the move is kept beside the chat.
	expect(await staged()).toBe(0);
});

it("refuses an incomplete upload and leaves no chat, no item, and the staging as it was", async () => {
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "hi")],
	});
	// Three were announced; one arrived.
	expect(await move.commitMove({ ...base, count: 3 })).toEqual({
		ok: false,
		reason: "incomplete",
	});
	expect(await chatsOf()).toEqual([]);
	expect(
		(await db.query("select 1 from agent_session_item")).rows,
	).toHaveLength(0);
	// A gap (position 0 and 2 only) is incomplete too.
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 2,
		items: [agent("a2", "late")],
	});
	expect(await move.commitMove({ ...base, count: 2 })).toEqual({
		ok: false,
		reason: "incomplete",
	});
	expect(await chatsOf()).toEqual([]);
});

it("refuses a commit with nothing staged", async () => {
	expect(await move.commitMove({ ...base, count: 2 })).toEqual({
		ok: false,
		reason: "no-staged-history",
	});
	expect(await chatsOf()).toEqual([]);
});

it("abort removes what was staged, only for its own user", async () => {
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "hi")],
	});
	expect(await move.abortMove("bob", moveId)).toBe(false);
	expect(await staged()).toBe(1);
	expect(await move.abortMove("alice", moveId)).toBe(true);
	expect(await staged()).toBe(0);
});

it("will not stage into, or commit, another user's move", async () => {
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "hi")],
	});
	// Bob names alice's move id: nothing of alice's is rewritten, and his commit finds nothing.
	await move.stageMoveItems({
		userId: "bob",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "STOLEN")],
	});
	expect(
		(
			await db.query<{ item: { text: string } }>(
				"select item from device_move_staging",
			)
		).rows.map((r) => r.item.text),
	).toEqual(["hi"]);
	expect(
		await move.commitMove({ ...base, userId: "bob", count: 1 }),
	).toMatchObject({ ok: false });
	expect(await chatsOf()).toEqual([]);
});

it("keeps a chat that already holds content and refuses the move; an empty leftover of the user's own is replaced", async () => {
	await db.query(
		"insert into agent_session(id,user_id,project_id,title) values($1,'alice',$2,'Old')",
		[chat, project],
	);
	await db.query(
		'insert into agent_session_item(session_id,position,kind,item_id,starts_turn,item) values($1,0,\'userMessage\',\'x\',true,\'{"kind":"userMessage","id":"x"}\')',
		[chat],
	);
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "hi")],
	});
	expect(await move.commitMove({ ...base, count: 1 })).toEqual({
		ok: false,
		reason: "chat-exists",
	});
	expect(
		(await db.query<{ title: string }>("select title from agent_session")).rows,
	).toEqual([{ title: "Old" }]);
	// Empty leftover: replaced.
	await db.query("delete from agent_session_item");
	expect(await move.commitMove({ ...base, count: 1 })).toEqual({ ok: true });
	expect(
		(await db.query<{ title: string }>("select title from agent_session")).rows,
	).toEqual([{ title: "Fix the redirect" }]);
	// Another user's chat of that id is never replaced.
	const second = randomUUID();
	const secondMove = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,title) values($1,'bob',$2,'Bobs')",
		[second, project],
	);
	await move.stageMoveItems({
		userId: "alice",
		moveId: secondMove,
		chatId: second,
		from: 0,
		items: [user("u1", "hi")],
	});
	expect(
		await move.commitMove({
			...base,
			moveId: secondMove,
			chatId: second,
			count: 1,
		}),
	).toEqual({ ok: false, reason: "chat-exists" });
	expect(
		(
			await db.query<{ user_id: string }>(
				"select user_id from agent_session where id=$1",
				[second],
			)
		).rows,
	).toEqual([{ user_id: "bob" }]);
});

it("sweeps an abandoned stage when a new one arrives", async () => {
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "hi")],
	});
	await db.query(
		"update device_move_staging set created_at = now() - interval '2 hours'",
	);
	await move.stageMoveItems({
		userId: "alice",
		moveId: randomUUID(),
		chatId: randomUUID(),
		from: 0,
		items: [user("u9", "new")],
	});
	expect(
		(
			await db.query<{ item: { id: string } }>(
				"select item from device_move_staging",
			)
		).rows.map((r) => r.item.id),
	).toEqual(["u9"]);
});

it("reads a cloud chat for the computer that will copy it, only for its owner", async () => {
	await db.query(
		"insert into project(id,user_id,full_name) values($1,'alice','alice/app')",
		[project],
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id,title,working_branch) values($1,'alice',$2,'In cloud','ytimesy/c1')",
		[chat, project],
	);
	for (const [i, item] of [
		user("u1", "a"),
		agent("a1", "b"),
		user("u2", "c"),
	].entries())
		await db.query(
			"insert into agent_session_item(session_id,position,kind,item_id,starts_turn,item) values($1,$2,$3,$4,$5,$6)",
			[chat, i, item.kind, item.id, item.kind === "userMessage", item],
		);
	const page = await move.cloudChatForComputer({
		userId: "alice",
		chatId: chat,
		from: 1,
		limit: 1,
	});
	expect(page).toMatchObject({
		title: "In cloud",
		branch: "ytimesy/c1",
		repository: "alice/app",
		total: 3,
		inCloud: true,
		running: false,
	});
	expect(page?.items.map((i) => i.position)).toEqual([1]);
	expect(
		await move.cloudChatForComputer({
			userId: "bob",
			chatId: chat,
			from: 0,
			limit: 10,
		}),
	).toBeNull();
});

it("finds the user's own project of a repository, in any case, and never another user's or a folder's", async () => {
	await db.exec(
		"alter table project add column repository_id bigint, add column created_at timestamptz default now()",
	);
	await db.query(
		"insert into project(id,user_id,full_name,repository_id) values($1,'alice','Alice/App',7),($2,'bob','alice/app',8),($3,'alice','alice/folder',null)",
		[project, randomUUID(), randomUUID()],
	);
	expect(await move.projectOfRepository("alice", "alice/app")).toBe(project);
	expect(await move.projectOfRepository("alice", "alice/other")).toBeNull();
	// A folder project (no repository) is never the target.
	expect(await move.projectOfRepository("alice", "alice/folder")).toBeNull();
	// Bob's project of the same name is Bob's.
	expect(await move.projectOfRepository("bob", "alice/app")).not.toBe(project);
});

const rowsOf = async () =>
	(
		await db.query<{ position: number; item: { id: string; text?: string } }>(
			"select position,item from agent_session_item order by position",
		)
	).rows;
const order = async () => (await rowsOf()).map((row) => row.item.id);
/** A chat moved with its history and the person's "yes". */
async function moved() {
	await move.stageMoveItems({
		userId: "alice",
		moveId,
		chatId: chat,
		from: 0,
		items: [user("u1", "move it"), agent("a1", "the plan"), user("yes", "yes")],
	});
	await move.commitMove({ ...base, count: 3 });
}
const rest = {
	userId: "alice",
	chatId: chat,
	after: "a1",
	items: [
		{ ...user("yes", "yes"), timing: { completedAt: 5 } },
		{ kind: "dynamicToolCall", id: "tool", tool: "move_to_cloud" },
		agent("done", "It is in the cloud."),
	],
};

it("puts the rest of the moving turn after its yes, once, however often it is sent", async () => {
	await moved();
	expect(await move.finishMovedTurn(rest)).toEqual({
		ok: true,
		projectId: project,
	});
	const first = await rowsOf();
	expect(first.map((row) => [row.position, row.item.id])).toEqual([
		[0, "u1"],
		[1, "a1"],
		[2, "yes"],
		[3, "tool"],
		[4, "done"],
	]);
	expect(first[2]?.item).toMatchObject({ timing: { completedAt: 5 } });
	const rev = async () =>
		(await db.query("select items_rev from agent_session")).rows;
	const before = await rev();
	expect(await move.finishMovedTurn(rest)).toMatchObject({ ok: true });
	expect(await rowsOf()).toEqual(first);
	expect(await rev()).toEqual(before);
});

it("puts it before what the person already sent and got in the cloud", async () => {
	await moved();
	await db.query(
		`insert into agent_session_item(session_id,position,kind,item_id,starts_turn,item)
		 values($1,3,'userMessage','next',true,$2),($1,4,'agentMessage','reply',false,$3)`,
		[chat, user("next", "add a changelog"), agent("reply", "ok")],
	);
	await move.finishMovedTurn(rest);
	expect(await order()).toEqual([
		"u1",
		"a1",
		"yes",
		"tool",
		"done",
		"next",
		"reply",
	]);
	expect((await rowsOf()).map((row) => row.position)).toEqual([
		0, 1, 2, 3, 4, 5, 6,
	]);
});

it("waits while a cloud turn runs, and changes nothing for anyone else's chat, one on a computer, or a place that is gone", async () => {
	await moved();
	await db.query("update agent_session set turn_status='running'");
	expect(await move.finishMovedTurn(rest)).toEqual({
		ok: false,
		reason: "running",
	});
	await db.query("update agent_session set turn_status='completed'");
	const gone = { ok: false, reason: "not-found" };
	expect(await move.finishMovedTurn({ ...rest, userId: "bob" })).toEqual(gone);
	expect(await move.finishMovedTurn({ ...rest, after: "nope" })).toEqual(gone);
	await db.query("update agent_session set execution_place='device'");
	expect(await move.finishMovedTurn(rest)).toEqual(gone);
	expect(await order()).toEqual(["u1", "a1", "yes"]);
});

// The way back: the chat goes to the computer and the cloud's row stays, out
// of every list, with everything in it (helpers' chats, restore points, turns).
describe("a chat that goes back to its computer", () => {
	const device = "33333333-3333-4333-8333-333333333333";
	const row = async () =>
		(
			await db.query<{
				execution_place: string;
				device_id: string | null;
				device_folder: string | null;
				archived_at: Date | null;
				provider_ref: string | null;
				working_branch: string;
			}>("select * from agent_session where id=$1", [chat])
		).rows[0];
	const itemIds = async () =>
		(
			await db.query<{ item_id: string }>(
				"select item_id from agent_session_item where session_id=$1 order by position",
				[chat],
			)
		).rows.map((item) => item.item_id);
	const up = async (id: string, items: { id: string }[]) => {
		await move.stageMoveItems({
			userId: "alice",
			moveId: id,
			chatId: chat,
			from: 0,
			items,
		});
		return move.commitMove({ ...base, moveId: id, count: items.length });
	};
	const back = (rev: string, userId = "alice") =>
		move.keepChatOnComputer({ userId, chatId: chat, deviceId: device, rev });
	const read = () =>
		move.cloudChatForComputer({
			userId: "alice",
			chatId: chat,
			from: 0,
			limit: 100,
		});
	const history = [user("u1", "hi"), agent("a1", "hello")];

	beforeEach(async () => {
		await up(moveId, history);
		await db.query("update agent_session set provider_ref='vm-1' where id=$1", [
			chat,
		]);
	});

	it("is marked, with its history and everything that hangs off it kept, and no folder name", async () => {
		const helper = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,parent_session_id) values($1,'alice',$2)",
			[helper, chat],
		);
		const rev = (await read())?.rev as string;
		expect(await back(rev)).toEqual({ ok: true, projectId: project });
		expect(await row()).toMatchObject({
			execution_place: "device",
			device_id: device,
			device_folder: MOVED_TO_COMPUTER,
		});
		expect((await row())?.archived_at).toBeInstanceOf(Date);
		expect(await itemIds()).toEqual(["u1", "a1"]);
		expect(await chatsOf()).toHaveLength(2);
		// The answer was lost and the computer asks again.
		expect(await back(rev)).toEqual({ ok: true, projectId: project });
	});

	it("never gives the marker out as a folder", async () => {
		const devices = await import("./local-devices");
		const { forkSourcePlacement } = await import("./conversation-fork");
		await back((await read())?.rev as string);
		expect(await devices.chatPlacement("alice", chat)).toEqual({
			place: "device",
			deviceId: device,
			folder: null,
			localOnly: true,
		});
		expect(await devices.projectThreadFolder("alice", project, device)).toBe(
			null,
		);
		expect((await forkSourcePlacement("alice", chat))?.folder).toBe(null);
	});

	it("stays in the cloud when the chat changed since the computer read it", async () => {
		const rev = (await read())?.rev as string;
		await move.finishMovedTurn({
			userId: "alice",
			chatId: chat,
			after: "a1",
			items: [agent("a2", "more")],
		});
		expect(await back(rev)).toEqual({ ok: false, reason: "changed" });
		expect(await row()).toMatchObject({
			execution_place: "cloud",
			archived_at: null,
		});
	});

	it.each([
		["runs", "update agent_session set turn_status='running'"],
		[
			"has a turn waiting to start",
			`insert into api_turn(id,session_id,state,messages) values(gen_random_uuid(),'${chat}','queued','[]')`,
		],
		[
			"has a message waiting",
			`insert into agent_peer_inbox(recipient_id,accepted) values('${chat}',false)`,
		],
		[
			"has a helper at work",
			`insert into agent_session(id,user_id,parent_session_id,turn_status) values(gen_random_uuid(),'alice','${chat}','running')`,
		],
	])("stays in the cloud while it %s", async (_, sql) => {
		const rev = (await read())?.rev as string;
		await db.exec(sql);
		expect((await read())?.running).toBe(true);
		expect(await back(rev)).toEqual({ ok: false, reason: "running" });
		expect((await row())?.execution_place).toBe("cloud");
	});

	it("is only its owner's to move", async () => {
		const rev = (await read())?.rev as string;
		expect(await back(rev, "bob")).toEqual({ ok: false, reason: "not-found" });
	});

	it("goes to the cloud again in the same row: the new history, a new machine, and context read from it", async () => {
		await db.query(
			'insert into api_turn(id,session_id,state,messages) values(gen_random_uuid(),$1,\'completed\',\'[{"role":"user","content":"old"}]\')',
			[chat],
		);
		const before = (await read())?.rev as string;
		await back(before);
		const longer = [...history, user("u2", "on the Mac"), agent("a2", "done")];
		expect(await up(randomUUID(), longer)).toEqual({ ok: true });
		expect(await itemIds()).toEqual(["u1", "a1", "u2", "a2"]);
		expect(await row()).toMatchObject({
			execution_place: "cloud",
			device_id: null,
			device_folder: null,
			archived_at: null,
			// The old machine has the files of before the Mac's work.
			provider_ref: null,
		});
		// The last cloud turn's saved context knows nothing of what the Mac added.
		expect(
			(await db.query<{ messages: unknown }>("select messages from api_turn"))
				.rows,
		).toEqual([{ messages: [] }]);
		// A page that read the chat before sees that it changed.
		expect(Number((await read())?.rev)).toBeGreaterThan(Number(before));
		// A mark that arrives late, for the chat as it was, moves nothing.
		expect(await back(before)).toEqual({ ok: false, reason: "changed" });
	});

	it("is not replaced by a history that lacks something the cloud holds", async () => {
		await back((await read())?.rev as string);
		expect(await up(randomUUID(), [user("u1", "hi")])).toEqual({
			ok: false,
			reason: "chat-exists",
		});
		expect(await itemIds()).toEqual(["u1", "a1"]);
		expect((await row())?.execution_place).toBe("device");
	});
});

describe("the cloud machine of a chat that moves", () => {
	const name = `ytimesy-ag-${chat.replaceAll("-", "").slice(0, 16)}`;
	const own = {
		onComputer: false,
		ref: "vm-1",
		named: true,
		shared: false,
		ranInCloud: true,
		checkouts: ["/home/ubuntu/app"],
	};
	const machine = (userId = "alice") => move.machineOfChat(userId, chat);
	beforeEach(async () => {
		await db.query(
			"insert into project(id,user_id,full_name) values($1,'alice','alice/app')",
			[project],
		);
		await db.query(
			"insert into agent_session(id,user_id,project_id,title,provider_ref,machine_provider) values($1,'alice',$2,'x','vm-1','freestyle')",
			[chat, project],
		);
		await db.query(
			"insert into infrastructure_vm_admission(slug,vm_id) values($1,'vm-1')",
			[name],
		);
		await db.query(
			"insert into api_turn(id,session_id,state) values(gen_random_uuid(),$1,'completed')",
			[chat],
		);
	});

	it("is the chat's own by its id and its name, whatever its generation", async () => {
		expect(await machine()).toEqual(own);
		await db.query("update infrastructure_vm_admission set slug=slug||'-r2'");
		expect(await machine()).toEqual(own);
	});
	it("is not the chat's own when the name is another chat's, or names another machine", async () => {
		await db.query(
			"update infrastructure_vm_admission set slug='ytimesy-ag-0000000000000000'",
		);
		expect(await machine()).toEqual({ ...own, named: false });
		await db.query(
			"update infrastructure_vm_admission set slug=$1,vm_id='vm-2'",
			[name],
		);
		expect(await machine()).toEqual({ ...own, named: false });
		await db.query("delete from infrastructure_vm_admission");
		expect(await machine()).toEqual({ ...own, named: false });
	});
	it("on EC2 the name is the id, and the files are elsewhere", async () => {
		await db.query(
			"update agent_session set provider_ref=$1,machine_provider='ec2'",
			[name],
		);
		expect(await machine()).toEqual({
			...own,
			ref: name,
			checkouts: ["/workspace"],
		});
	});
	it("is shared when another chat, a project's template or a build holds it; its own helpers do not count", async () => {
		const helper = randomUUID();
		const deeper = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,parent_session_id,provider_ref) values($1,'alice',$2,'vm-1'),($3,'alice',$1,'vm-1')",
			[helper, chat, deeper],
		);
		expect(await machine()).toEqual(own);
		await db.query(
			"update agent_session set parent_session_id=null where id=$1",
			[deeper],
		);
		expect(await machine()).toEqual({ ...own, shared: true });
		await db.query("delete from agent_session where id=$1", [deeper]);
		await db.query(
			"insert into workspace(id,user_id,provider_ref) values(gen_random_uuid(),'bob','vm-1')",
		);
		expect(await machine()).toEqual({ ...own, shared: true });
		await db.query("delete from workspace");
		await db.query(
			"insert into environment_build(id,provider_ref) values(gen_random_uuid(),'vm-1')",
		);
		expect(await machine()).toEqual({ ...own, shared: true });
	});
	it("names every repository of the project", async () => {
		await db.query(
			"insert into project_repository values($1,'alice/api',1),($1,'alice/app',0)",
			[project],
		);
		expect((await machine())?.checkouts).toEqual([
			"/home/ubuntu/app",
			"/home/ubuntu/api",
		]);
	});
	it("a chat bound to no machine says whether it ever ran in the cloud", async () => {
		await db.query("update agent_session set provider_ref=null");
		expect(await machine()).toEqual({ ...own, ref: null, named: false });
		await db.query("delete from api_turn");
		expect(await machine()).toMatchObject({ ref: null, ranInCloud: false });
		await db.query("insert into session_checkpoint(session_id) values($1)", [
			chat,
		]);
		expect(await machine()).toMatchObject({ ref: null, ranInCloud: true });
	});
	it("says when the chat is on a computer: only then may its machine go", async () => {
		await db.query(
			"update agent_session set execution_place='device',device_folder=$1",
			[MOVED_TO_COMPUTER],
		);
		expect(await machine()).toEqual({ ...own, onComputer: true });
		await db.query("update agent_session set device_folder='folder:0'");
		expect(await machine()).toEqual(own);
	});
	it("is only its owner's to know", async () => {
		expect(await machine("bob")).toBeNull();
	});
});

describe("the cloud's copy of a chat that is on a computer", () => {
	const plain = randomUUID();
	beforeEach(async () => {
		await db.query(
			"insert into project(id,user_id,full_name) values($1,'alice','alice/app')",
			[project],
		);
		// Two chats long archived, each with a machine and a current checkpoint:
		// one the person archived, one that went back to their computer.
		for (const [id, vm] of [
			[chat, "vm-1"],
			[plain, "vm-2"],
		])
			await db.query(
				`insert into agent_session(id,user_id,project_id,title,provider_ref,status,updated_at,archived_at)
				 values($1,'alice',$2,'x',$3,'ready',now()-interval '400 days',now()-interval '400 days')`,
				[id, project, vm],
			);
		await db.query(
			"insert into session_checkpoint(session_id,executor_id) values($1,'vm-1'),($2,'vm-2')",
			[chat, plain],
		);
		await db.query(
			"update agent_session set execution_place='device',device_id=gen_random_uuid(),device_folder=$2 where id=$1",
			[chat, MOVED_TO_COMPUTER],
		);
	});
	const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

	it("is in no list and outlives the archive's keep, with its machine", async () => {
		expect(ids(await archive.listArchived("alice"))).toEqual([plain]);
		expect(ids(await archive.expiredArchives())).toEqual([plain]);
		expect(ids(await archive.archivedChatsToRelease())).toEqual([plain]);
	});
	it("no storage sweep takes its machine: nobody looked at what it holds", async () => {
		expect(await storage.idleChatMachineIds(24)).toEqual(["vm-2"]);
		const evictable = await storage.leastRecentlyUsedEvictionCandidates();
		expect(evictable.map((vm) => vm.vmId)).toEqual(["vm-2"]);
	});
	it("a restore does not bring it back beside the chat on the computer", async () => {
		expect(await archive.setChatArchived("alice", chat, false)).toBe(false);
		expect(await archive.setChatArchived("alice", plain, false)).toBe(true);
	});
});
