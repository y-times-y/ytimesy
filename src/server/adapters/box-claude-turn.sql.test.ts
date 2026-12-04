import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claudeCodeTurnRevision } from "#/domain/claude-code-route";
import type { SessionItem } from "#/domain/session-item";
import { TURN_BOX_CLAUDE_MESSAGE_TAIL } from "#/domain/turn-box-protocol";
import { LOCAL_DEVICE_COLUMNS_SQL } from "./test-local-device-columns";

/**
 * A Claude Code turn on a runner box, against PGlite with the real migrations
 * and a 13 MB chat (the owner's Super agent chat is 13 MB of items): the
 * claim carries no size that could refuse it, the history is the turn's own
 * items and the last messages, and progress, checkpoint and finalize write the
 * turn's own items from the explicit `from` and the messages after the tail,
 * leaving everything earlier in place (docs/turn-runner-boxes.md, "What
 * crosses the wire").
 */
const holder = vi.hoisted(() => ({
	query: vi.fn(),
	connect: vi.fn(),
}));
vi.mock("./database", () => ({ database: () => holder }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));
vi.mock("../services/turn-analytics", () => ({
	captureTurnStarted: vi.fn(),
	captureTurnFinished: vi.fn(),
}));

const migration = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");

let db: PGlite;
const chat = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const item = (id: string, text: string, kind = "agentMessage") =>
	({ kind, id, text }) as unknown as SessionItem;
const user = (id: string, text = `question ${id}`) =>
	item(id, text, "userMessage");
const CHAT_ITEMS = 2_000;
const MESSAGES = 3_000;

async function run(sql: string, values?: unknown[]) {
	const result = await db.query(sql, values);
	return { ...result, rowCount: result.affectedRows ?? result.rows.length };
}

beforeEach(async () => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	db = new PGlite();
	await db.exec(`
	 create table public.agent_session(id uuid primary key, waiting_on text, user_id text, harness text, parent_session_id uuid, task_access text, task_state text, turn_status text, items jsonb not null default '[]', updated_at timestamptz default now());
	 create table api_turn(content_home text not null default 'account',id uuid primary key,session_id uuid not null,user_id text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,executor text not null default 'node',run_attempts int not null default 0,connection_id uuid,connection_revision text,base_turn_id uuid,base_version text,base_count int,failover jsonb,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now());
	 create table agent_task_command_receipt(parent_session_id uuid, request_id text);`);
	await db.exec(LOCAL_DEVICE_COLUMNS_SQL);
	await db.exec(
		"alter table api_turn add column if not exists model_id text, add column if not exists settings jsonb default '{}'",
	);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
		"20261130010000_agent_session_items_tail_enabled.sql",
		"20261130090000_transcript_rows_source.sql",
		"20261130100000_api_turn_message_rows.sql",
	])
		await db.exec(migration(name));
	holder.query.mockImplementation(run);
	holder.connect.mockImplementation(async () => ({
		// The claim is one multi-statement batch (a simple-protocol query).
		query: (sql: string, values?: unknown[]) =>
			values ? run(sql, values) : db.exec(sql),
		release: () => {},
	}));
}, 60_000);
afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await db.close();
});

/** The owner's big chat (about 13 MB of items) with the turn's request last, and a Claude Code turn queued on it. */
async function bigChatWithQueuedTurn(revision = claudeCodeTurnRevision()) {
	const filler = "y".repeat(6_500);
	const items = [
		...Array.from({ length: CHAT_ITEMS }, (_, index) =>
			index % 2 ? item(`a${index}`, filler) : user(`u${index}`, filler),
		),
		user("request", "now do the thing"),
	];
	const messages = Array.from({ length: MESSAGES }, (_, index) => ({
		role: index % 2 ? "assistant" : "user",
		content: `m${index}`,
	}));
	await db.query(
		"insert into agent_session(id,user_id,harness,turn_status,items) values($1,'alice','api','running',$2::jsonb)",
		[chat, JSON.stringify(items)],
	);
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,executor,items,messages,connection_revision,model_id)
		 values($1,$2,'alice','queued','node',$3::jsonb,$4::jsonb,$5,'claude-sonnet-5-5')`,
		[
			turnId,
			chat,
			JSON.stringify({ from: "request" }),
			JSON.stringify(messages),
			revision,
		],
	);
	const bytes = JSON.stringify(items).length;
	return { items, messages, bytes };
}

it("a Claude Code turn on a 13 MB chat is claimed by a box with no size that could refuse it", async () => {
	const { bytes } = await bigChatWithQueuedTurn();
	expect(bytes).toBeGreaterThan(12_500_000);
	const { claimApiTurn } = await import("./api-turns");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	expect(claimed?.id).toBe(turnId);
	// Nothing large comes back with the claim, and no size is counted.
	expect(claimed?.history_bytes).toBe(0);
	expect(claimed?.items_from).toBe("request");
	expect(claimed?.items_whole).toBe(false);
	expect(JSON.stringify(claimed).length).toBeLessThan(4_000);
});

it("another turn's claim counts its model messages only, never the chat's items", async () => {
	await bigChatWithQueuedTurn("rev-1");
	const { claimApiTurn } = await import("./api-turns");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	const messagesBytes = JSON.stringify(
		Array.from({ length: MESSAGES }, (_, index) => ({
			role: index % 2 ? "assistant" : "user",
			content: `m${index}`,
		})),
	).length;
	expect(claimed?.history_bytes).toBeGreaterThan(0);
	expect(claimed?.history_bytes).toBeLessThan(messagesBytes * 1.2);
});

it("a row that still holds the whole transcript is marked, for the claim to hand to the chat's object", async () => {
	await bigChatWithQueuedTurn();
	await db.query("update api_turn set items=$2::jsonb where id=$1", [
		turnId,
		JSON.stringify([user("request")]),
	]);
	const { claimApiTurn } = await import("./api-turns");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	expect(claimed?.items_whole).toBe(true);
	expect(claimed?.items_from).toBeNull();
});

it("the history of a Claude Code turn is its own items and the last messages, a few KB of a 13 MB chat", async () => {
	await bigChatWithQueuedTurn();
	const { claimApiTurn } = await import("./api-turns");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	const lease = claimed?.lease_id as string;
	const { boxTurnHistory } = await import("./active-turn-history");
	const history = await boxTurnHistory(turnId, lease, "request", {
		messageTail: TURN_BOX_CLAUDE_MESSAGE_TAIL,
	});
	if (!history || history.notModified) throw new Error("no history");
	expect(history.items.map((entry) => entry.id)).toEqual(["request"]);
	expect(history.messages).toHaveLength(TURN_BOX_CLAUDE_MESSAGE_TAIL);
	expect(history.messagesFrom).toBe(MESSAGES - TURN_BOX_CLAUDE_MESSAGE_TAIL);
	expect((history.messages[0] as { content: string }).content).toBe(
		`m${MESSAGES - TURN_BOX_CLAUDE_MESSAGE_TAIL}`,
	);
	expect(JSON.stringify(history).length).toBeLessThan(20_000);
	// Unchanged since: the version answers not-modified with no payload.
	const again = await boxTurnHistory(turnId, lease, "request", {
		messageTail: TURN_BOX_CLAUDE_MESSAGE_TAIL,
		knownVersion: history.version,
	});
	expect(again).toEqual({ notModified: true, version: history.version });
	// A turn that is not Claude Code is sent all its messages.
	const whole = await boxTurnHistory(turnId, lease, "request");
	if (!whole || whole.notModified) throw new Error("no history");
	expect(whole.messages).toHaveLength(MESSAGES);
	expect(whole.messagesFrom).toBe(0);
	// The wrong first item, or another lease, finds nothing.
	expect(await boxTurnHistory(turnId, lease, "u0")).toBeNull();
	expect(
		await boxTurnHistory(
			turnId,
			"33333333-3333-4333-8333-333333333333",
			"request",
		),
	).toBeNull();
});

it("progress, checkpoint and finalize write the turn's own items from the explicit from and the messages after the tail; the 13 MB chat is untouched", async () => {
	const { messages } = await bigChatWithQueuedTurn();
	const {
		claimApiTurn,
		checkpointApiTurn,
		publishApiTurnProgress,
		finalizeApiTurn,
	} = await import("./api-turns");
	const { boxWriteTurn } = await import("./turn-box-edge");
	const { readRunningApiTurnIdentity } = await import("./api-turns");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	const lease = claimed?.lease_id as string;
	const identity = await readRunningApiTurnIdentity(turnId, lease);
	if (!identity) throw new Error("no identity");
	expect(identity.items_from).toBe("request");
	const columnBefore = (
		await db.query<{ n: number }>(
			"select octet_length(items::text) as n from agent_session where id=$1",
			[chat],
		)
	).rows[0].n;

	// What the box sends: the turn's own items, the first being `from`'s.
	const first = [user("request", "now do the thing"), item("r1", "working")];
	const wire = (value: unknown) => JSON.stringify(value).length;
	await publishApiTurnProgress(boxWriteTurn(identity, first), first);
	const second = [...first, item("r2", "more")];
	await publishApiTurnProgress(boxWriteTurn(identity, second), second);
	expect(wire(second)).toBeLessThan(2_000);

	const state = async () =>
		(
			await db.query<{ n: number; rows: string[] }>(
				`select octet_length(items::text) as n,
				 (select array_agg(item_id order by position) from agent_session_item where session_id=$1 and position >= jsonb_array_length(items)) as rows
				 from agent_session where id=$1`,
				[chat],
			)
		).rows[0];
	let now = await state();
	// The chat's own column is not rewritten: only the rows after it grow.
	expect(now.n).toBe(columnBefore);
	expect(now.rows).toEqual(["r1", "r2"]);

	// A checkpoint: messages relative to the tail the box was sent.
	const offset = MESSAGES - TURN_BOX_CLAUDE_MESSAGE_TAIL;
	const boxMessages = [
		...messages.slice(offset),
		{ role: "assistant", content: "done" },
	];
	const third = [...second, item("r3", "final")];
	await checkpointApiTurn(
		boxWriteTurn(identity, third),
		boxMessages as never,
		third,
		undefined,
		offset,
	);
	now = await state();
	expect(now.n).toBe(columnBefore);
	const saved = (
		await db.query<{ messages: { content: string }[] }>(
			"select api_turn_effective_messages(t) as messages from api_turn t where id=$1",
			[turnId],
		)
	).rows[0].messages;
	expect(saved).toHaveLength(MESSAGES + 1);
	expect(saved[0].content).toBe("m0");
	expect(saved[offset - 1].content).toBe(`m${offset - 1}`);
	expect(saved.at(-1)?.content).toBe("done");

	// Finalize writes the last rows; the chat's array stays as it was.
	const settled = await finalizeApiTurn(
		boxWriteTurn(identity, third),
		"completed",
		third,
		boxMessages as never,
		offset,
	);
	expect(settled).toBe("completed");
	const final = await db.query<{ count: number; effective: number }>(
		`select octet_length(items::text) as count,
		 jsonb_array_length(agent_session_effective_items(s)) as effective from agent_session s where id=$1`,
		[chat],
	);
	expect(final.rows[0].count).toBe(columnBefore);
	// The chat's 2,000 earlier items, then the turn's four.
	expect(final.rows[0].effective).toBe(CHAT_ITEMS + 4);
	const savedAfter = (
		await db.query<{ n: number }>(
			"select api_turn_message_count(t) as n from api_turn t where id=$1",
			[turnId],
		)
	).rows[0].n;
	expect(savedAfter).toBe(MESSAGES + 1);
});

it("a splice past the saved messages writes nothing", async () => {
	await bigChatWithQueuedTurn();
	const { claimApiTurn, checkpointApiTurn, readRunningApiTurnIdentity } =
		await import("./api-turns");
	const { boxWriteTurn } = await import("./turn-box-edge");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	const identity = await readRunningApiTurnIdentity(
		turnId,
		claimed?.lease_id as string,
	);
	if (!identity) throw new Error("no identity");
	const items = [user("request"), item("r1", "x")];
	await expect(
		checkpointApiTurn(
			boxWriteTurn(identity, items),
			[],
			items,
			undefined,
			MESSAGES + 1,
		),
	).rejects.toThrow(/lease was lost/);
});

it("a box turn's start note reads the chat's first message and the turn's request from the item rows", async () => {
	await bigChatWithQueuedTurn();
	const { claimApiTurn, readTurnNoteItems } = await import("./api-turns");
	const claimed = await claimApiTurn(2, 8, "node", undefined, [], "box");
	const notes = await readTurnNoteItems(turnId, claimed?.lease_id as string);
	expect(notes.map((entry) => entry.id)).toEqual(["u0", "request"]);
});
