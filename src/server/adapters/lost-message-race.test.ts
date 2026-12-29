import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SessionItemId } from "#/domain/ids";
import { applyBackgroundCommandExits } from "./agent-sessions";
import {
	abandonApiTurn,
	patchSettledTurnItem,
	replaceSettledTurnItem,
} from "./api-turns";
import { addSessionRequestUsage } from "./subagents";
import { setThreadModel } from "./thread-model";
import { ensureTranscriptSchema } from "./transcript-test-schema";

/**
 * A message sent while a finished turn is still being touched up is kept.
 * Two connections must overlap, which PGlite (one connection) cannot do, so
 * this runs a throwaway Postgres; skipped where none is installed.
 */
const holder = vi.hoisted(() => ({ pool: undefined as unknown }));
vi.mock("./database", () => ({ database: () => holder.pool }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: async () => undefined,
}));

const linux = "/usr/lib/postgresql";
const bin = [
	"/opt/homebrew/opt/postgresql@17/bin",
	"/usr/local/opt/postgresql@17/bin",
	...(existsSync(linux)
		? readdirSync(linux).map((version) => join(linux, version, "bin"))
		: []),
].find((dir) => existsSync(join(dir, "initdb")));

const chat = "11111111-1111-4111-8111-111111111111";
const done = "22222222-2222-4222-8222-222222222222";
const turn = { id: done, session_id: chat, user_id: "u" };
const first = { id: "u1", kind: "userMessage", text: "First" };
const sent = { id: "u2", kind: "userMessage", text: "Second" };
let dir = "";
let pool: Pool;

beforeAll(async () => {
	if (!bin) return;
	// A short path: a socket's is limited to about 100 characters.
	dir = mkdtempSync(
		join(process.platform === "darwin" ? "/tmp" : tmpdir(), "pg-"),
	);
	const data = join(dir, "data");
	execFileSync(join(bin, "initdb"), [
		"-D",
		data,
		"-U",
		"postgres",
		"-A",
		"trust",
	]);
	execFileSync(
		join(bin, "pg_ctl"),
		[
			"-D",
			data,
			"-o",
			`-k ${dir} -c listen_addresses=''`,
			"-l",
			join(dir, "log"),
			"-w",
			"start",
		],
		{ stdio: "ignore" },
	);
	pool = new Pool({ host: dir, user: "postgres", database: "postgres" });
	holder.pool = pool;
	await pool.query(`create table agent_session(id uuid primary key,user_id text,items jsonb not null default '[]',updated_at timestamptz default now());
	 create table api_turn(id uuid primary key,session_id uuid,user_id text,state text,items jsonb not null default '[]',updated_at timestamptz default now());`);
	await pool.query(`alter table agent_session add column project_id text default 'p',add column parent_session_id uuid,add column agent_role text,add column chat_role text,
	  add column listed_model_id text,add column model_selection jsonb,add column task_state text,add column content_home text,add column harness text,add column task_access text;
	 alter table api_turn add column lease_id uuid,add column created_at timestamptz default now(),add column executor text,add column model_id text,add column connection_revision text;
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,accepted boolean default false,queued_send jsonb);`);
	await ensureTranscriptSchema({
		exec: (sql: string) => pool.query(sql),
		query: (sql: string) => pool.query(sql),
	} as unknown as PGlite);
}, 60_000);
afterAll(async () => {
	if (!bin || !dir) return;
	await pool?.end();
	execFileSync(
		join(bin, "pg_ctl"),
		["-D", join(dir, "data"), "-m", "immediate", "stop"],
		{
			stdio: "ignore",
		},
	);
	rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
	if (!bin) return;
	await pool.query("truncate api_turn,agent_session cascade");
	await pool.query(
		"insert into agent_session(id,user_id,items,turn_status) values($1,'u',$2,'completed')",
		[chat, JSON.stringify([first])],
	);
	await pool.query(
		"insert into api_turn(id,session_id,user_id,state,items) values($1,$2,'u','completed',$3)",
		[done, chat, JSON.stringify({ from: "u1" })],
	);
});

/** Runs `write` while a send holds the chat, and lets the send commit only once the write waits for it. */
async function duringSend(write: () => Promise<unknown>) {
	const send = await pool.connect();
	try {
		await send.query("begin");
		await send.query("select 1 from agent_session where id=$1 for update", [
			chat,
		]);
		await send.query("select agent_session_append_rows($1,$2::jsonb)", [
			chat,
			JSON.stringify([sent]),
		]);
		const writing = write();
		await vi.waitFor(
			async () => {
				const waiting = await pool.query(
					"select 1 from pg_stat_activity where wait_event_type='Lock'",
				);
				expect(waiting.rowCount).toBe(1);
			},
			{ timeout: 5_000, interval: 20 },
		);
		await send.query("commit");
		return await writing;
	} finally {
		send.release();
	}
}
const saved = async () =>
	(
		await pool.query<{ item: Record<string, unknown> }>(
			"select item from agent_session_item where session_id=$1 order by position",
			[chat],
		)
	).rows.map((row) => row.item);

it.skipIf(!bin)(
	"saving a suggestion keeps a message sent meanwhile",
	async () => {
		expect(
			await duringSend(() => patchSettledTurnItem(turn, "u1", { note: "x" })),
		).toBe(true);
		expect(await saved()).toEqual([{ ...first, note: "x" }, sent]);
	},
);

it.skipIf(!bin)(
	"replacing a finished item keeps a message sent meanwhile",
	async () => {
		const next = { kind: "notice", id: SessionItemId("u1"), message: "Done" };
		expect(
			await duringSend(() => replaceSettledTurnItem(turn, "u1", next as never)),
		).toBe(true);
		expect(await saved()).toEqual([next, sent]);
	},
);

it.skipIf(!bin)(
	"adding a request's usage keeps a message sent meanwhile",
	async () => {
		expect(
			await duringSend(() =>
				addSessionRequestUsage(chat, (items) => [
					{ ...(items[0] as object), usage: 1 },
					...items.slice(1),
				]),
			),
		).toBe(true);
		expect(await saved()).toEqual([{ ...first, usage: 1 }, sent]);
	},
);

it.skipIf(!bin)(
	"an item the chat does not hold is not tried again",
	async () => {
		expect(await patchSettledTurnItem(turn, "gone", { note: "x" })).toBe(false);
	},
);

const command = {
	id: "c1",
	kind: "dynamicToolCall",
	background: { id: "bg" },
};
const answer = { id: "a2", kind: "agentMessage", text: "The answer" };

/** A running turn (u2) whose executor saves its answer, ending it or not, while `write` waits. */
async function duringTurnWrite(
	ends: boolean,
	write: () => Promise<unknown>,
	/** Runs to its end while the executor still holds the chat; `write` then follows. */
	beside?: () => Promise<unknown>,
) {
	await pool.query("update agent_session set items=$2 where id=$1", [
		chat,
		JSON.stringify([first, command]),
	]);
	await pool.query("select agent_session_append_rows($1,$2::jsonb)", [
		chat,
		JSON.stringify([sent]),
	]);
	await pool.query(
		"update agent_session set turn_status='running' where id=$1",
		[chat],
	);
	await pool.query(
		"update api_turn set state='running',lease_id=$1,items=$2 where id=$1",
		[done, JSON.stringify({ from: "u2" })],
	);
	const executor = await pool.connect();
	try {
		await executor.query("begin");
		await executor.query(
			"update api_turn set state=$2,updated_at=now() where id=$1",
			[done, ends ? "completed" : "running"],
		);
		await executor.query("select 1 from agent_session where id=$1 for update", [
			chat,
		]);
		await executor.query(
			"select agent_session_write_turn_rows($1,'u2',$2::jsonb,(select items_rev+1 from agent_session where id=$1))",
			[chat, JSON.stringify([sent, answer])],
		);
		await executor.query(
			"update agent_session set items_rev=items_rev+1,turn_status=$2 where id=$1",
			[chat, ends ? "completed" : "running"],
		);
		if (beside) await beside();
		const writing = write();
		if (!beside)
			await vi.waitFor(
				async () => {
					const waiting = await pool.query(
						"select 1 from pg_stat_activity where wait_event_type='Lock'",
					);
					expect(waiting.rowCount).toBe(1);
				},
				{ timeout: 3_000, interval: 20 },
			);
		await executor.query("commit");
		return await writing;
	} finally {
		// Destroyed, so a failed test leaves no open transaction behind.
		executor.release(true);
	}
}

it.skipIf(!bin)(
	"changing the model as a turn ends keeps the turn's answer",
	async () => {
		await duringTurnWrite(true, () =>
			setThreadModel({
				userId: "u",
				projectId: "p",
				sessionId: chat,
				modelId: "m",
				harness: "codex",
				line: "Model changed",
				changeId: "x",
			}),
		);
		const items = await saved();
		expect(items.slice(0, 4)).toEqual([first, command, sent, answer]);
		expect(items).toHaveLength(5);
	},
);

it.skipIf(!bin)(
	"a background command's exit leaves a running turn's chat alone",
	async () => {
		let result: unknown;
		await duringTurnWrite(
			true,
			async () => undefined,
			async () => {
				result = await applyBackgroundCommandExits("u", chat, [
					{ id: "bg", exitCode: 0, endedAt: 1, announced: false } as never,
				]);
			},
		);
		// Still open: the watcher closes the card on its next pass.
		expect(result).toEqual({ changed: false, open: true });
		expect((await saved()).map((item) => item.id)).toEqual([
			"u1",
			"c1",
			"u2",
			"a2",
		]);
	},
);

it.skipIf(!bin)(
	"failing a turn as it saves progress keeps that progress",
	async () => {
		await duringTurnWrite(false, () => abandonApiTurn(done, done));
		expect((await saved()).map((item) => item.id)).toEqual([
			"u1",
			"c1",
			"u2",
			"a2",
			`${done}:lost`,
		]);
	},
);
