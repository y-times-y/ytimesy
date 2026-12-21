import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 3 (docs/design/local-first-chats.md, 3.3): the server's side of a chat
 * whose content stays on a computer, against a real Postgres engine (PGlite)
 * with the real migration (supabase/migrations/20261203030000_content_home.sql).
 * Registering, touching and finalizing write metadata only, and the migration's
 * triggers refuse every content write for such a chat.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
const recorded = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./usage-rollup", () => ({ recordTurnUsage: recorded }));
vi.mock("./database", () => ({
	database: () => ({
		query: (sql: string, values?: unknown[]) =>
			(holder.db as PGlite)
				.query(sql, values)
				.then((r) => ({ ...r, rowCount: r.affectedRows ?? r.rows.length })),
		connect: async () => ({
			query: (sql: string, values?: unknown[]) =>
				(holder.db as PGlite)
					.query(sql, values)
					.then((r) => ({ ...r, rowCount: r.affectedRows ?? r.rows.length })),
			release: () => {},
		}),
	}),
}));
vi.mock("./list-change-notes", () => ({ noteSessionsChanged: () => {} }));

const free = await import("./content-free-turns");

let db: PGlite;
const user = "alice";
const device = randomUUID();
const project = randomUUID();
const workspace = randomUUID();
const chat = randomUUID();

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`
	 create table local_device(id uuid primary key,user_id text,name text,revoked_at timestamptz);
	 create table agent_session(id uuid primary key,user_id text not null,project_id uuid,workspace_id uuid,harness text,title text not null default 'New session',
	  briefing text,items jsonb not null default '[]',status text,execution_place text not null default 'cloud',device_id uuid,device_folder text,
	  turn_status text default 'idle',task_state text,task_prompt text,task_summary text,selected_branch text,base_branch text,working_branch text,
	  parent_session_id uuid,chat_role text,listed_model_id text,machine_provider text,updated_at timestamptz default now());
	 create table agent_session_item(session_id uuid,position int,item jsonb);
	 create table agent_task_command_receipt(parent_session_id uuid,request_id text,status text,response jsonb);
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb);
	 create table api_turn(id uuid primary key,session_id uuid not null,user_id text not null,connection_id uuid,connection_revision text,model_id text,
	  state text not null,lease_id uuid,heartbeat_at timestamptz,messages jsonb not null default '[]',items jsonb not null default '[]',
	  idempotency_key text,executor text,settings jsonb,device_id uuid,cancel_requested boolean not null default false,updated_at timestamptz default now());
	 create table api_turn_message(turn_id uuid references api_turn(id),position int,message jsonb);`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261203030000_content_home.sql",
			"utf8",
		),
	);
	await db.query("insert into local_device values($1,$2,'Het Mac',null)", [
		device,
		user,
	]);
});
afterEach(() => db.close());

const route = "local/codex/gpt-5";
const row = async (sql: string, values: unknown[] = []) =>
	(await db.query<Record<string, unknown>>(sql, values)).rows[0];

describe("a chat whose content stays on the computer", () => {
	it("opens as a metadata row: neutral label, opaque folder, no content", async () => {
		const id = await free.openContentFreeChat({
			userId: user,
			projectId: project,
			workspaceId: workspace,
			deviceId: device,
			folderId: "folder:0123456789abcdef01234567",
			chatId: chat,
		});
		expect(id).toBe(chat);
		expect(
			await row(
				"select title,device_folder,content_home,execution_place from agent_session",
			),
		).toEqual({
			title: "Chat on Het Mac",
			device_folder: "folder:0123456789abcdef01234567",
			content_home: "device",
			execution_place: "device",
		});
	});

	it("registers a turn with the state only: empty messages and items, neutral label, running", async () => {
		await free.openContentFreeChat({
			userId: user,
			projectId: project,
			workspaceId: workspace,
			deviceId: device,
			folderId: "folder:0123456789abcdef01234567",
			chatId: chat,
		});
		const turnId = randomUUID();
		const outcome = await free.registerContentFreeTurn({
			userId: user,
			deviceId: device,
			chatId: chat,
			turnId,
			leaseId: randomUUID(),
			routeId: route,
			messageId: randomUUID(),
		});
		expect(outcome).toEqual({ ok: true, turnId });
		const turn = await row(
			"select state,messages,items,content_home,executor,model_id from api_turn",
		);
		expect(turn).toMatchObject({
			state: "running",
			messages: [],
			items: [],
			content_home: "device",
			executor: "device",
		});
		expect(await row("select turn_status,title from agent_session")).toEqual({
			turn_status: "running",
			title: "Chat on Het Mac",
		});
		expect(
			(await row("select count(*)::int as n from agent_session_item")).n,
		).toBe(0);
	});

	it("places a chat the app opened ahead of its first message (cloud, empty) on the computer, in the opaque folder", async () => {
		await db.query(
			"insert into agent_session(id,user_id,title) values($1,$2,'New session')",
			[chat, user],
		);
		const turnId = randomUUID();
		const placed = await free.registerContentFreeTurn({
			userId: user,
			deviceId: device,
			chatId: chat,
			turnId,
			leaseId: randomUUID(),
			routeId: route,
			messageId: randomUUID(),
			placeFolderId: "folder:0123456789abcdef01234567",
		});
		expect(placed).toEqual({ ok: true, turnId });
		expect(
			await row(
				"select execution_place,device_id::text,device_folder,content_home,title from agent_session",
			),
		).toEqual({
			execution_place: "device",
			device_id: device,
			device_folder: "folder:0123456789abcdef01234567",
			content_home: "device",
			title: "Chat on Het Mac",
		});
		// Without a folder to place it in, a cloud chat is not taken.
		const other = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,title) values($1,$2,'New session')",
			[other, user],
		);
		expect(
			await free.registerContentFreeTurn({
				userId: user,
				deviceId: device,
				chatId: other,
				turnId: randomUUID(),
				leaseId: randomUUID(),
				routeId: route,
				messageId: randomUUID(),
			}),
		).toMatchObject({ ok: false, code: "not-here" });
	});

	it("settles with the state only, and a stop that raced completion wins", async () => {
		await free.openContentFreeChat({
			userId: user,
			projectId: project,
			workspaceId: workspace,
			deviceId: device,
			folderId: "folder:0123456789abcdef01234567",
			chatId: chat,
		});
		const turnId = randomUUID();
		const lease = randomUUID();
		await free.registerContentFreeTurn({
			userId: user,
			deviceId: device,
			chatId: chat,
			turnId,
			leaseId: lease,
			routeId: route,
			messageId: randomUUID(),
		});
		await free.touchContentFreeTurn({ id: turnId, lease_id: lease });
		expect(
			await free.finalizeContentFreeTurn(
				{ id: turnId, lease_id: lease },
				"completed",
				{ inputTokens: 12, outputTokens: 3, cacheReadTokens: 4 },
			),
		).toBe("completed");
		expect(recorded).toHaveBeenCalledWith(turnId, "gpt-5", {
			inputTokens: 12,
			outputTokens: 3,
			cacheReadTokens: 4,
			known: true,
		});
		expect(await row("select turn_status from agent_session")).toEqual({
			turn_status: "completed",
		});
		// settled: the lease no longer writes
		await expect(
			free.touchContentFreeTurn({ id: turnId, lease_id: lease }),
		).rejects.toThrow(/lease was lost/);
		expect(
			await free.finalizeContentFreeTurn(
				{ id: turnId, lease_id: lease },
				"completed",
			),
		).toBeNull();
	});

	it("keeps a Y² chat and a helper on the account path", async () => {
		const base = { userId: user, deviceId: device, routeId: route };
		for (const column of ["chat_role", "parent_session_id"]) {
			const special = randomUUID();
			await db.query(
				`insert into agent_session(id,user_id,title,execution_place,device_id,device_folder,${column})
				 values($1,$2,'Y²','device',$3,'folder:0123456789abcdef01234567',${column === "chat_role" ? "'y2'" : "gen_random_uuid()"})`,
				[special, user, device],
			);
			expect(
				await free.registerContentFreeTurn({
					...base,
					chatId: special,
					turnId: randomUUID(),
					leaseId: randomUUID(),
					messageId: randomUUID(),
				}),
			).toMatchObject({ ok: false, code: "account-chat" });
		}
	});

	it("refuses a second turn while one runs, a chat in another place, and a chat that holds content", async () => {
		await free.openContentFreeChat({
			userId: user,
			projectId: project,
			workspaceId: workspace,
			deviceId: device,
			folderId: "folder:0123456789abcdef01234567",
			chatId: chat,
		});
		const base = {
			userId: user,
			deviceId: device,
			chatId: chat,
			routeId: route,
		};
		await free.registerContentFreeTurn({
			...base,
			turnId: randomUUID(),
			leaseId: randomUUID(),
			messageId: randomUUID(),
		});
		expect(
			await free.registerContentFreeTurn({
				...base,
				turnId: randomUUID(),
				leaseId: randomUUID(),
				messageId: randomUUID(),
			}),
		).toMatchObject({ ok: false, code: "queued" });
		expect(
			await free.registerContentFreeTurn({
				...base,
				deviceId: randomUUID(),
				turnId: randomUUID(),
				leaseId: randomUUID(),
				messageId: randomUUID(),
			}),
		).toMatchObject({ ok: false, code: "not-here" });
		expect(
			await free.registerContentFreeTurn({
				...base,
				chatId: randomUUID(),
				turnId: randomUUID(),
				leaseId: randomUUID(),
				messageId: randomUUID(),
			}),
		).toMatchObject({ ok: false, code: "not-found" });

		// An existing chat with content in the account is not migrated.
		const old = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,title,items,execution_place,device_id,device_folder) values($1,$2,'my secret title',$3::jsonb,'device',$4,'/Users/a/b')",
			[
				old,
				user,
				JSON.stringify([{ kind: "userMessage", id: "u1", text: "hello" }]),
				device,
			],
		);
		expect(
			await free.registerContentFreeTurn({
				...base,
				chatId: old,
				turnId: randomUUID(),
				leaseId: randomUUID(),
				messageId: randomUUID(),
			}),
		).toMatchObject({
			ok: false,
			code: "account-chat",
			message: "This chat is stored in your account.",
		});
	});
});

describe("the migration refuses content for a device chat", () => {
	beforeEach(async () => {
		await free.openContentFreeChat({
			userId: user,
			projectId: project,
			workspaceId: workspace,
			deviceId: device,
			folderId: "folder:0123456789abcdef01234567",
			chatId: chat,
		});
	});
	const refused = (sql: string, values: unknown[] = []) =>
		expect(db.query(sql, values)).rejects.toThrow(
			/device chat content is not stored here/,
		);

	it("item rows, receipts (tool results, conversation points) and queued messages", async () => {
		await refused("insert into agent_session_item values($1,0,'{}')", [chat]);
		await refused(
			"insert into agent_task_command_receipt values($1,'r','done','{}')",
			[chat],
		);
		await refused("insert into agent_peer_inbox values('i',$1,'m','{}')", [
			chat,
		]);
		// an agent's plain peer message (no queued send) is not chat content
		await db.query(
			"insert into agent_peer_inbox(id,recipient_id,message) values('p',$1,'ping')",
			[chat],
		);
	});

	it("the chat's own columns: items, briefing, task text, branch names and a real title", async () => {
		await refused(
			"update agent_session set items='[{\"a\":1}]'::jsonb where id=$1",
			[chat],
		);
		await refused("update agent_session set briefing='b' where id=$1", [chat]);
		await refused("update agent_session set task_prompt='p' where id=$1", [
			chat,
		]);
		await refused(
			"update agent_session set working_branch='ytimesy/x' where id=$1",
			[chat],
		);
		await refused(
			"update agent_session set title='Fix the login bug' where id=$1",
			[chat],
		);
		await db.query(
			"update agent_session set title='Chat on Other Mac' where id=$1",
			[chat],
		);
	});

	it("a turn's messages, items and message rows", async () => {
		const turnId = randomUUID();
		await free.registerContentFreeTurn({
			userId: user,
			deviceId: device,
			chatId: chat,
			turnId,
			leaseId: randomUUID(),
			routeId: route,
			messageId: randomUUID(),
		});
		await refused(
			'update api_turn set messages=\'[{"role":"user"}]\'::jsonb where id=$1',
			[turnId],
		);
		await refused(
			'update api_turn set items=\'[{"id":"x"}]\'::jsonb where id=$1',
			[turnId],
		);
		await refused("insert into api_turn_message values($1,0,'{}')", [turnId]);
	});

	it("leaves an account chat alone", async () => {
		const old = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,title,items) values($1,$2,'Fix the login bug','[{\"a\":1}]')",
			[old, user],
		);
		await db.query("insert into agent_session_item values($1,0,'{}')", [old]);
	});

	it("refuses a bulk statement that holds one device-chat row among account rows, and writes none of them", async () => {
		const old = randomUUID();
		await db.query("insert into agent_session(id,user_id) values($1,$2)", [
			old,
			user,
		]);
		await refused(
			"insert into agent_session_item select $1::uuid, g, '{}'::jsonb from generate_series(0,4) g union all select $2::uuid, 0, '{}'::jsonb",
			[old, chat],
		);
		expect(
			(await row("select count(*)::int as n from agent_session_item")).n,
		).toBe(0);
		await refused(
			"insert into agent_task_command_receipt select $1::uuid,'a'||g,'done','{}'::jsonb from generate_series(0,2) g union all select $2::uuid,'b','done','{}'::jsonb",
			[old, chat],
		);
		expect(
			(await row("select count(*)::int as n from agent_task_command_receipt"))
				.n,
		).toBe(0);
	});

	it("refuses an update that makes a stored row a device chat's content, and an upsert onto one", async () => {
		const old = randomUUID();
		await db.query("insert into agent_session(id,user_id) values($1,$2)", [
			old,
			user,
		]);
		await db.query("insert into agent_session_item values($1,0,'{}')", [old]);
		await refused("update agent_session_item set session_id=$1", [chat]);
		await refused(
			"insert into agent_session_item values($1,0,'{}') on conflict do nothing",
			[chat],
		);
		await refused(
			"insert into agent_peer_inbox values('q',$1,'m','{}') on conflict (id) do update set queued_send=excluded.queued_send",
			[chat],
		);
	});

	it("lets every account chat write all of these, in bulk and singly", async () => {
		const old = randomUUID();
		await db.query("insert into agent_session(id,user_id) values($1,$2)", [
			old,
			user,
		]);
		await db.query(
			"insert into agent_session_item select $1::uuid, g, '{}'::jsonb from generate_series(0,99) g",
			[old],
		);
		await db.query("update agent_session_item set item='{\"a\":1}'");
		await db.query(
			"insert into agent_task_command_receipt values($1,'r','done','{}')",
			[old],
		);
		await db.query("insert into agent_peer_inbox values('i',$1,'m','{}')", [
			old,
		]);
		const turnId = randomUUID();
		await db.query(
			"insert into api_turn(id,session_id,user_id,state,messages) values($1,$2,$3,'queued','[{\"role\":\"user\"}]')",
			[turnId, old, user],
		);
		await db.query("insert into api_turn_message values($1,0,'{}')", [turnId]);
		await db.query(
			'update api_turn set items=\'[{"id":"x"}]\'::jsonb where id=$1',
			[turnId],
		);
	});

	it("the migration can run again, and its validation file validates the checks it added NOT VALID", async () => {
		const sql = fs.readFileSync(
			"supabase/migrations/20261203030000_content_home.sql",
			"utf8",
		);
		await db.exec(sql);
		await refused("insert into agent_session_item values($1,0,'{}')", [chat]);
		const unvalidated = async () =>
			(
				await db.query<{ conname: string }>(
					"select conname from pg_constraint where conname like '%content_home_check' and not convalidated order by 1",
				)
			).rows.map((r) => r.conname);
		expect(await unvalidated()).toEqual([
			"agent_session_content_home_check",
			"api_turn_content_home_check",
		]);
		await db.exec(
			fs.readFileSync(
				"supabase/migrations/20261203030100_content_home_validate.sql",
				"utf8",
			),
		);
		expect(await unvalidated()).toEqual([]);
		// still enforced after validation
		await expect(
			db.query("update agent_session set content_home='cloud' where id=$1", [
				chat,
			]),
		).rejects.toThrow(/content_home_check/);
		expect(
			(
				await db.query(
					"select 1 from pg_proc where proname = 'refuse_device_content'",
				)
			).rows,
		).toEqual([]);
	});
});
