import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { ModelMessage } from "ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionItemId } from "#/domain/ids";
import type { SessionItem } from "#/domain/session-item";
import {
	type ApiTurn,
	claimApiTurn,
	enqueueApiTurn,
	finalizeApiTurn,
} from "#/server/adapters/api-turns";
import {
	QUEUED_CLAIM_TTL_MS,
	type QueuedUserSend,
	queueUserMessageWhileRunning,
	removeQueuedUserMessage,
	takeNextQueuedUserMessages,
	updateQueuedUserMessage,
} from "#/server/adapters/queued-user-messages";

/**
 * MSG-01 and MSG-05 (docs/invariants/message-delivery.md) on the real queue
 * and turn SQL (PGlite), with the harness of
 * src/server/adapters/interruption-faults.test.ts. Deliveries are driven step
 * by step the way src/server/services/queued-user-messages.ts runs them
 * (take, then enqueueApiTurn with the batch's last message id as the
 * idempotency key), so each interleaving below is one the code allows.
 */
const holder = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock("#/server/adapters/database", () => ({ database: () => holder }));
vi.mock("#/server/adapters/conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));
vi.mock("#/server/adapters/turn-history-mirror", () => ({
	mirrorTurnHistory: vi.fn(),
}));
vi.mock("#/server/adapters/turn-runner-boxes", () => ({
	boxRoutingFacts: vi.fn(),
	turnRunnerBoxAlive: vi.fn(async () => false),
}));
vi.mock("#/server/adapters/infrastructure-usage", () => ({
	assertUsageWindowsOpen: vi.fn(async () => {}),
}));
vi.mock("#/server/adapters/training-consent", () => ({
	trainingEligibleAtTurnStart: () => "false",
}));
vi.mock("#/server/adapters/conversation-recovery", () => ({
	recordConversationPoint: vi.fn(async () => {}),
	storePointMessages: vi.fn(async () => null),
	turnMessagesObject: vi.fn(() => null),
	recoveredConversation: vi.fn(async () => null),
}));
vi.mock("#/server/services/turn-analytics", () => ({
	captureTurnStarted: vi.fn(),
	captureTurnFinished: vi.fn(),
}));

const USER = "alice";
const MODEL = "connection|model";
const connection = randomUUID();
const REVISION = "rev-1";
let db: PGlite;
let chat: string;
let tail: Promise<void>;

function acquire() {
	let release!: () => void;
	const previous = tail;
	tail = new Promise<void>((resolve) => {
		release = resolve;
	});
	return previous.then(() => release);
}
async function run(sql: string, values?: unknown[]) {
	if (!values && sql.startsWith("begin;")) {
		const results = await db.exec(sql);
		return results.map((result) => ({
			...result,
			rowCount: result.affectedRows ?? result.rows.length,
		}));
	}
	const result = await db.query(sql, values);
	return { ...result, rowCount: result.affectedRows ?? result.rows.length };
}

beforeEach(async () => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {}); // usage rollup: no model_connection.provider here
	tail = Promise.resolve();
	db = new PGlite();
	await db.exec(`
	 create table agent_session(id uuid primary key,user_id text,project_id uuid,parent_session_id uuid,task_state text,task_access text,chat_role text,archived_at timestamptz,harness text,listed_model_id text,items jsonb not null default '[]',turn_status text default 'idle',items_rev bigint not null default 0,updated_at timestamptz default now());
	 create table project(id uuid primary key,user_id text,y_enabled boolean);
	 create table workspace(id uuid primary key,user_id text,project_id uuid,status text,provider_ref text,template_snapshot_id text);
	 create table model_connection(id uuid primary key,user_id text,revision text);
	 create table agent_task_command_receipt(parent_session_id uuid,request_id text,status text,response jsonb);
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb,accepted boolean not null default false,created_at timestamptz default clock_timestamp());
	 create table api_turn(id uuid primary key,session_id uuid not null,user_id text not null,connection_id uuid,model_id text not null,connection_revision text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now(),idempotency_key text,executor text not null default 'node',settings jsonb,failover jsonb,training_eligible boolean not null default false,base_turn_id uuid,base_version text,base_count int,run_attempts int not null default 0,box_tool_identity text);
	 create unique index api_turn_one_active on api_turn(session_id) where state in ('queued','running');`);
	holder.query.mockImplementation(async (sql: string, values?: unknown[]) => {
		const release = await acquire();
		try {
			return await run(sql, values);
		} finally {
			release();
		}
	});
	holder.connect.mockImplementation(async () => {
		const release = await acquire();
		return {
			query: (sql: string, values?: unknown[]) => run(sql, values),
			release: () => release(),
		};
	});
	chat = randomUUID();
	const project = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,harness,project_id) values($1,$2,'api',$3)",
		[chat, USER, project],
	);
	await db.query(
		"insert into workspace values(gen_random_uuid(),$1,$2,'ready','vm',null)",
		[USER, project],
	);
	await db.query("insert into model_connection values($1,$2,$3)", [
		connection,
		USER,
		REVISION,
	]);
});
afterEach(async () => {
	vi.restoreAllMocks();
	await db.close();
});

const userItem = (text: string): SessionItem =>
	({
		kind: "userMessage",
		id: SessionItemId(randomUUID()),
		text,
	}) as SessionItem;
const queuedSend = (item: SessionItem): QueuedUserSend => ({
	item: item as QueuedUserSend["item"],
	message: (item as { text: string }).text,
	harnessId: "api",
	modelId: MODEL,
	released: true,
});

/** enqueueApiTurn as deliverQueuedSend calls it: the batch appended, the last message's id as the key. */
function startTurnWith(batch: readonly QueuedUserSend[]) {
	const last = batch[batch.length - 1] as QueuedUserSend;
	return enqueueApiTurn({
		sessionId: chat,
		userId: USER,
		connectionId: connection,
		revision: REVISION,
		modelId: MODEL,
		routeId: MODEL,
		messages: [
			{ role: "user", content: batch.map((s) => s.message).join("\n\n") },
		] as ModelMessage[],
		items: [],
		appendItems: batch.map((s) => s.item),
		idempotencyKey: last.item.id,
	});
}
async function runTurnToEnd(answer: string) {
	const turn = (await claimApiTurn(2, 10, "node", chat)) as ApiTurn;
	await finalizeApiTurn(turn, "completed", [
		...turn.items,
		{ kind: "agentMessage", id: randomUUID(), text: answer } as SessionItem,
	]);
}
/** A turn running, with these messages waiting behind it. */
async function runningTurnWithQueue(...texts: string[]) {
	const first = queuedSend(userItem("first"));
	await startTurnWith([first]);
	const running = (await claimApiTurn(2, 10, "node", chat)) as ApiTurn;
	const queued = texts.map((text) => queuedSend(userItem(text)));
	for (const send of queued)
		expect(await queueUserMessageWhileRunning(USER, chat, send)).toBe("queued");
	await finalizeApiTurn(running, "completed", running.items);
	return queued;
}
const lapseClaims = () =>
	db.query(
		`update agent_peer_inbox set queued_send=jsonb_set(queued_send,'{claimedAt}',to_jsonb((extract(epoch from now())*1000)::bigint - ${QUEUED_CLAIM_TTL_MS + 1000}))`,
	);
const userTexts = async () =>
	(
		await db.query<{ items: { kind: string; text?: string }[] }>(
			"select items from agent_session where id=$1",
			[chat],
		)
	).rows[0]?.items
		.filter((item) => item.kind === "userMessage")
		.map((item) => item.text) ?? [];

it("MSG-01 counterexample: a delivery that stalls past the claim TTL delivers its message a second time", async () => {
	await runningTurnWithQueue("second", "third");
	// Delivery A, the held-send sweep (deliverHeldSendsInChat), takes one message.
	// Its alreadySent check (the transcript does not hold "second" yet) passes, then it stalls.
	const a = await takeNextQueuedUserMessages(USER, chat, 1);
	expect(a.map((s) => s.message)).toEqual(["second"]);
	// A's claim lapses; delivery B, the turn-end drain, takes both and runs its turn.
	await lapseClaims();
	const b = await takeNextQueuedUserMessages(USER, chat);
	expect(b.map((s) => s.message)).toEqual(["second", "third"]);
	await startTurnWith(b);
	await runTurnToEnd("did second and third");
	// A resumes. Its key ("second") is not B's ("third") and the chat is idle: a second turn starts.
	await startTurnWith(a);
	expect(await userTexts()).toEqual(["first", "second", "third", "second"]);
});

it("MSG-01 control: when the second delivery's batch ends with the same message, the key catches the replay", async () => {
	await runningTurnWithQueue("second");
	const a = await takeNextQueuedUserMessages(USER, chat, 1);
	await lapseClaims();
	const b = await takeNextQueuedUserMessages(USER, chat);
	await startTurnWith(b);
	await runTurnToEnd("did second");
	await startTurnWith(a);
	expect(await userTexts()).toEqual(["first", "second"]);
});

it("MSG-05 counterexample: a message removed while a delivery holds it is still answered", async () => {
	const [second] = await runningTurnWithQueue("second");
	const taken = await takeNextQueuedUserMessages(USER, chat);
	expect(
		await removeQueuedUserMessage(
			USER,
			chat,
			(second as QueuedUserSend).item.id,
		),
	).toBe(true); // the person is told it was removed
	await startTurnWith(taken);
	expect(await userTexts()).toEqual(["first", "second"]);
});

it("MSG-05 counterexample: an edit to a message a delivery holds is accepted and then lost", async () => {
	const [second] = await runningTurnWithQueue("second");
	const taken = await takeNextQueuedUserMessages(USER, chat);
	expect(
		await updateQueuedUserMessage(
			USER,
			chat,
			(second as QueuedUserSend).item.id,
			"second, corrected",
			"second, corrected",
		),
	).toBe(true);
	await startTurnWith(taken);
	expect(await userTexts()).toEqual(["first", "second"]);
	expect((await db.query("select 1 from agent_peer_inbox")).rows).toHaveLength(
		0,
	);
});
