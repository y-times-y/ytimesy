import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { ModelMessage } from "ai";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentTaskStatus, taskStatusFromTurn } from "#/domain/agent-task";
import { restedMs } from "#/domain/helper-wait";
import { SessionItemId } from "#/domain/ids";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";
import { subagentBudgetCheck } from "#/domain/sidekick";
import { helperForkReleaseBlocker } from "#/domain/subagent";
import { stopChatAndHelpers } from "../services/cancel-server-turn";
import { sendQueuingBehindRace } from "../services/send-race";
import { reserveAgentTaskStart } from "./agent-capacity";
import {
	type ApiTurn,
	abandonApiTurn,
	BOX_DROPS_BEFORE_OBJECT,
	cancelApiTurn,
	checkpointApiTurn,
	claimApiTurn,
	enqueueApiTurn,
	expireApiTurnLeases,
	finalizeApiTurn,
	reassignStrandedBoxTurns,
	renewApiTurn,
	requeueInterruptedBoxTurns,
} from "./api-turns";
import {
	chatsWithReleasableHeldSends,
	QUEUED_CLAIM_TTL_MS,
	type QueuedUserSend,
	queueUserMessageWhileRunning,
	restoreQueuedUserMessages,
	takeNextQueuedUserMessages,
} from "./queued-user-messages";
import {
	serverPeerMessageAccepted,
	stageServerPeerMessage,
} from "./server-peer-inbox";
import { lastTurnWasStopped } from "./stopped-chat";
import { helperForksDueForRelease } from "./subagents";
import { LOCAL_DEVICE_COLUMNS_SQL } from "./test-local-device-columns";
import { ensureTranscriptSchema } from "./transcript-test-schema";

/**
 * Fault injection against the real queue and lease SQL on PGlite: a user
 * message is never lost and a turn's lease is always recoverable. Faults are
 * injected by direct row updates (a stale heartbeat, a lapsed claim) instead
 * of timers, since the SQL reads the database clock.
 *
 * PGlite has one connection, so the pool below serializes whole transactions
 * (a held client keeps the lock until release). Two racing sends therefore
 * run one after the other, which is what the chat row's `for update` makes
 * them do in Postgres; the lock itself is not exercised here.
 */
const holder = vi.hoisted(() => ({
	query: vi.fn(),
	connect: vi.fn(),
}));
vi.mock("./database", () => ({ database: () => holder }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));
vi.mock("./turn-history-mirror", () => ({ mirrorTurnHistory: vi.fn() }));
vi.mock("./turn-runner-boxes", () => ({
	boxRoutingFacts: vi.fn(),
	turnRunnerBoxAlive: vi.fn(async () => false),
}));
vi.mock("./infrastructure-usage", () => ({
	assertUsageWindowsOpen: vi.fn(async () => {}),
}));
vi.mock("./training-consent", () => ({
	trainingEligibleAtTurnStart: () => "false",
}));
// The one read of the helpers under a stopped chat; its rows are this file's.
vi.mock("./agent-sessions", async (original) => ({
	...(await original<typeof import("./agent-sessions")>()),
	descendantAgentSessionMetadata: vi.fn(
		async (_user: string, root: string) =>
			(
				await holder.query(
					'select id,agent_role as "agentRole",turn_status as "turnStatus",project_id as "projectId" from agent_session where parent_session_id=$1',
					[root],
				)
			).rows,
	),
}));
vi.mock("./conversation-turn-control", async (original) => ({
	...(await original<typeof import("./conversation-turn-control")>()),
	coordinateConversationTurn: vi.fn(async () => true),
}));
vi.mock("./conversation-recovery", () => ({
	recordConversationPoint: vi.fn(async () => {}),
	storePointMessages: vi.fn(async () => null),
	turnMessagesObject: vi.fn(() => null),
	recoveredConversation: vi.fn(async () => null),
}));
vi.mock("../services/turn-analytics", () => ({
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

/** One connection: a caller owns it from acquire to release. */
function acquire() {
	let release!: () => void;
	const previous = tail;
	tail = new Promise<void>((resolve) => {
		release = resolve;
	});
	return previous.then(() => release);
}
async function run(sql: string, values?: unknown[]) {
	// A multi-statement batch (claimApiTurn) goes through exec.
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
	tail = Promise.resolve();
	db = new PGlite();
	await db.exec(`
	 create table agent_session(content_home text not null default 'account', id uuid primary key,user_id text,project_id uuid,parent_session_id uuid,task_state text,task_access text,chat_role text,archived_at timestamptz,harness text,listed_model_id text,items jsonb not null default '[]',turn_status text default 'idle',items_rev bigint not null default 0,updated_at timestamptz default now());
	 create table project(id uuid primary key,user_id text,y_enabled boolean);
	 create table workspace(id uuid primary key,user_id text,project_id uuid,status text,provider_ref text,template_snapshot_id text);
	 create table model_connection(id uuid primary key,user_id text,revision text);
	 create table agent_task_command_receipt(parent_session_id uuid,request_id text,status text,response jsonb);
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb,accepted boolean not null default false,created_at timestamptz default clock_timestamp());
	 create table api_turn(content_home text not null default 'account', id uuid primary key,session_id uuid not null,user_id text not null,connection_id uuid,model_id text not null,connection_revision text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now(),idempotency_key text,executor text not null default 'node',settings jsonb,failover jsonb,training_eligible boolean not null default false,base_turn_id uuid,base_version text,base_count int,run_attempts int not null default 0,box_tool_identity text);
	 create unique index api_turn_one_active on api_turn(session_id) where state in ('queued','running');`);
	await db.exec(LOCAL_DEVICE_COLUMNS_SQL);
	await ensureTranscriptSchema(db);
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

const userItem = (text: string, id: string = randomUUID()): SessionItem =>
	({ kind: "userMessage", id: SessionItemId(id), text }) as SessionItem;
const answerItem = (text: string): SessionItem =>
	({ kind: "agentMessage", id: randomUUID(), text }) as SessionItem;

const queuedSend = (item: SessionItem, released = true): QueuedUserSend => ({
	item: item as QueuedUserSend["item"],
	message: (item as { text: string }).text,
	harnessId: "api",
	modelId: MODEL,
	released,
});

/** The send path: starts a turn, or queues behind a running one (send-race.ts). */
async function sendMessage(text: string, id = randomUUID()) {
	const item = userItem(text, id);
	const attempt = Effect.promise(async () => {
		await enqueueApiTurn({
			sessionId: chat,
			userId: USER,
			connectionId: connection,
			revision: REVISION,
			modelId: MODEL,
			routeId: MODEL,
			messages: [{ role: "user", content: text }] as ModelMessage[],
			items: [],
			appendItems: [item],
			idempotencyKey: `send:${id}`,
		});
		return "started" as const;
	});
	const queueBehind = async () => {
		const result = await queueUserMessageWhileRunning(
			USER,
			chat,
			queuedSend(item),
		);
		return result === "queued" ? ("queued" as const) : null;
	};
	return {
		id,
		outcome: await Effect.runPromise(
			sendQueuingBehindRace(attempt, queueBehind),
		),
	};
}

/** What startQueuedUserTurn does: take the waiting messages, start their turn, restore them if it fails. */
async function deliverQueued() {
	const batch = await takeNextQueuedUserMessages(USER, chat);
	if (!batch.length) return [];
	try {
		await enqueueApiTurn({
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
			idempotencyKey: `deliver:${batch[0]?.item.id}`,
		});
	} catch (error) {
		await restoreQueuedUserMessages(chat, batch);
		throw error;
	}
	return batch;
}

const claim = () => claimApiTurn(2, 10, "node", chat);
async function claimed() {
	const turn = await claim();
	if (!turn) throw new Error("expected a queued turn to claim");
	return turn;
}
const finish = (turn: ApiTurn, answer: string) =>
	finalizeApiTurn(turn, "completed", [...turn.items, answerItem(answer)]);

const staleHeartbeat = (seconds: number, turnId?: string) =>
	db.query(
		`update api_turn set heartbeat_at=now()-($1::int * interval '1 second') where state='running' and ($2::uuid is null or id=$2::uuid)`,
		[seconds, turnId ?? null],
	);
const lapseClaims = () =>
	db.query(
		`update agent_peer_inbox set queued_send=jsonb_set(queued_send,'{claimedAt}',to_jsonb((extract(epoch from now())*1000)::bigint - ${QUEUED_CLAIM_TTL_MS + 1000}))`,
	);
const turns = async () =>
	(
		await db.query<{
			id: string;
			state: string;
			run_attempts: number;
			messages: { content: string }[];
		}>(
			"select id,state,run_attempts,api_turn_effective_messages(t) as messages from api_turn t order by created_at",
		)
	).rows;
const inboxRows = async () =>
	(await db.query<{ id: string }>("select id from agent_peer_inbox")).rows;
const sessionRow = async () =>
	(
		await db.query<{ turn_status: string; items: SessionItem[] }>(
			"select turn_status,agent_session_effective_items(s) as items from agent_session s where id=$1",
			[chat],
		)
	).rows[0] as { turn_status: string; items: SessionItem[] };
const texts = async () =>
	(await sessionRow()).items.map((item) => (item as { text?: string }).text);
const userTexts = async () =>
	(await sessionRow()).items
		.filter((item) => item.kind === "userMessage")
		.map((item) => (item as { text: string }).text);

/** The invariants every scenario ends on. */
async function expectNothingLost(expectedUserTexts: string[]) {
	expect(await userTexts()).toEqual(expectedUserTexts);
	expect(await inboxRows()).toEqual([]);
	const active = (await turns()).filter((t) =>
		["queued", "running"].includes(t.state),
	);
	expect(active).toEqual([]);
	expect((await sessionRow()).turn_status).not.toBe("running");
}

it("(1) a delivery that dies between claiming a message and creating its turn: the claim lapses, the message is delivered exactly once", async () => {
	expect((await sendMessage("first")).outcome).toBe("started");
	const running = await claimed();
	expect((await sendMessage("second")).outcome).toBe("queued");
	await finish(running, "answer 1");

	// The drain claims "second", then dies: no turn, no restore.
	const dead = await takeNextQueuedUserMessages(USER, chat);
	expect(dead.map((s) => s.message)).toEqual(["second"]);
	expect(await inboxRows()).toHaveLength(1);
	expect((await turns()).filter((t) => t.state === "queued")).toHaveLength(0);
	// While the claim is live nobody else takes it (no double delivery) ...
	expect(await takeNextQueuedUserMessages(USER, chat)).toEqual([]);
	// ... and the sweep that finds waiting messages ignores it too.
	expect(await chatsWithReleasableHeldSends(undefined, 10)).toEqual([]);

	// The claim lapses; the sweep sees the chat again and a drain delivers.
	await lapseClaims();
	await db.query(
		"update agent_peer_inbox set created_at=now()-interval '5 minutes'",
	);
	expect(await chatsWithReleasableHeldSends(undefined, 10)).toEqual([
		expect.objectContaining({ sessionId: chat }),
	]);
	expect((await deliverQueued()).map((s) => s.message)).toEqual(["second"]);
	// Delivered exactly once: a second drain, a replay of the dead drain's own
	// delivery, and a restore of its stale batch change nothing.
	expect(await deliverQueued()).toEqual([]);
	await restoreQueuedUserMessages(chat, dead);
	expect(await inboxRows()).toHaveLength(0);
	const second = await claimed();
	expect(second.messages).toEqual([{ role: "user", content: "second" }]);
	await finish(second, "answer 2");
	expect(await userTexts()).toEqual(["first", "second"]);
	expect((await turns()).map((t) => t.state)).toEqual([
		"completed",
		"completed",
	]);
	await expectNothingLost(["first", "second"]);
});

it("(1b) a delivery whose turn cannot start is restored with its place in line", async () => {
	await sendMessage("first");
	const running = await claimed();
	await sendMessage("a");
	await sendMessage("b");
	await finish(running, "ok");
	const taken = await takeNextQueuedUserMessages(USER, chat, 1);
	// The chat is locked running again (a wake won the race): enqueue refuses.
	await db.query("update agent_session set turn_status='running' where id=$1", [
		chat,
	]);
	await expect(
		enqueueApiTurn({
			sessionId: chat,
			userId: USER,
			connectionId: connection,
			revision: REVISION,
			modelId: MODEL,
			routeId: MODEL,
			messages: [{ role: "user", content: "a" }] as ModelMessage[],
			items: [],
			appendItems: taken.map((s) => s.item),
		}),
	).rejects.toThrow();
	await restoreQueuedUserMessages(chat, taken);
	await db.query(
		"update agent_session set turn_status='completed' where id=$1",
		[chat],
	);
	expect(
		(await takeNextQueuedUserMessages(USER, chat, 1)).map((s) => s.message),
	).toEqual(["a"]);
});

it("(2) the box dies mid-turn: requeued with its checkpoint, a second box takes it, the old lease is refused everywhere", async () => {
	await sendMessage("build it");
	const first = await claimed();
	const saved: ModelMessage[] = [
		{ role: "user", content: "build it" },
		{ role: "assistant", content: "step 1 done" },
	];
	await checkpointApiTurn(first, saved, [...first.items, answerItem("step 1")]);

	// The box stops heartbeating for 45 s+.
	await staleHeartbeat(60);
	// While the turn waits for a new box the chat is still locked: a send queues.
	expect(await requeueInterruptedBoxTurns()).toBe(1);
	expect((await sendMessage("also this")).outcome).toBe("queued");
	const [requeued] = await turns();
	expect(requeued).toMatchObject({ state: "queued", run_attempts: 1 });
	expect(requeued?.messages).toEqual(saved);

	const second = await claimed();
	expect(second.id).toBe(first.id);
	expect(second.lease_id).not.toBe(first.lease_id);
	expect(second.messages).toEqual(saved);

	// The old lease's writes are all refused.
	expect(await renewApiTurn(first)).toBe(false);
	await expect(checkpointApiTurn(first, saved, first.items)).rejects.toThrow(
		/lease was lost/,
	);
	expect(await finalizeApiTurn(first, "completed", first.items)).toBeNull();
	expect(await abandonApiTurn(first.id, first.lease_id as string)).toBe(false);
	expect(await renewApiTurn(second)).toBe(true);
	expect((await turns())[0]?.state).toBe("running");

	expect(await finish(second, "all built")).toBe("completed");
	// The queued message is delivered after the resumed turn ends.
	expect((await deliverQueued()).map((s) => s.message)).toEqual(["also this"]);
	await finish(await claimed(), "and that");
	await expectNothingLost(["build it", "also this"]);
});

it("a claimed turn with a fresh heartbeat is not recovered just because its claim is old", async () => {
	await sendMessage("prepare the orchard");
	const first = await claimed();
	await db.query(
		"update api_turn set updated_at=now()-interval '90 seconds', heartbeat_at=now() where id=$1",
		[first.id],
	);

	// An empty checkpoint does not distinguish an unstarted turn from a model
	// request or external operation whose result has not yet been saved.
	expect(await requeueInterruptedBoxTurns()).toBe(0);
	expect(await claim()).toBeNull();
	expect((await turns())[0]).toMatchObject({
		state: "running",
		run_attempts: 0,
	});
	expect(await renewApiTurn(first)).toBe(true);
});

it("(3) a zombie 'running' turn with a stale heartbeat blocks a send: the message queues, never errors, and is delivered after takeover", async () => {
	await sendMessage("long job");
	await claimed();
	await staleHeartbeat(600);

	const sent = await sendMessage("are you there?");
	expect(sent.outcome).toBe("queued");
	expect(await inboxRows()).toHaveLength(1);
	// Nothing drains a running chat, even with a dead turn.
	expect(await takeNextQueuedUserMessages(USER, chat)).toEqual([]);

	// The sweep takes the zombie over; the message waits for the resumed turn.
	await expireApiTurnLeases();
	expect((await turns())[0]).toMatchObject({
		state: "queued",
		run_attempts: 1,
	});
	const resumed = await claimed();
	await finish(resumed, "done");
	expect((await deliverQueued()).map((s) => s.message)).toEqual([
		"are you there?",
	]);
	await finish(await claimed(), "yes");
	await expectNothingLost(["long job", "are you there?"]);
});

it("(4) two sends racing a turn start: exactly one starts, the other queues, both answered in order", async () => {
	const results = await Promise.all([sendMessage("one"), sendMessage("two")]);
	expect(results.map((r) => r.outcome).sort()).toEqual(["queued", "started"]);
	expect(await turns()).toHaveLength(1);
	const startedText = (await turns())[0]?.messages[0]?.content as string;
	const queuedText = startedText === "one" ? "two" : "one";

	await finish(await claimed(), `answer ${startedText}`);
	expect((await deliverQueued()).map((s) => s.message)).toEqual([queuedText]);
	await finish(await claimed(), `answer ${queuedText}`);

	await expectNothingLost([startedText, queuedText]);
	expect(await texts()).toEqual([
		startedText,
		`answer ${startedText}`,
		queuedText,
		`answer ${queuedText}`,
	]);
});

it("(5) renewal: ours inside the window keeps going, a long gap is refused yet recoverable by the sweep, a foreign lease is refused", async () => {
	await sendMessage("work");
	const turn = await claimed();
	// Inside the 45 s window with nobody having taken over: succeeds.
	await staleHeartbeat(40);
	expect(await renewApiTurn(turn)).toBe(true);
	// A foreign lease on the same turn is refused and does not refresh it.
	await staleHeartbeat(30);
	expect(await renewApiTurn({ ...turn, lease_id: randomUUID() })).toBe(false);
	const beat = async () =>
		(
			await db.query<{ age: number }>(
				"select extract(epoch from now()-heartbeat_at)::float as age from api_turn",
			)
		).rows[0]?.age ?? 0;
	expect(await beat()).toBeGreaterThan(25);

	// A gap past the window: the DB row still names our lease and nobody took
	// it over, yet renewal is refused (freshness is part of the fence) ...
	await staleHeartbeat(50);
	expect(await renewApiTurn(turn)).toBe(false);
	expect(await finalizeApiTurn(turn, "completed", turn.items)).toBeNull();
	// ... and that is recoverable, not stuck: the sweep requeues it under a new lease.
	expect(await requeueInterruptedBoxTurns()).toBe(1);
	const next = await claimed();
	expect(next.lease_id).not.toBe(turn.lease_id);
	expect(await renewApiTurn(turn)).toBe(false);
	expect(await renewApiTurn(next)).toBe(true);
	await finish(next, "ok");
	await expectNothingLost(["work"]);
});

it("(6) the object that took a turn over dies too: the turn fails visibly, the queued message is still delivered and the chat is unlocked", async () => {
	await sendMessage("risky");
	for (let attempt = 0; attempt < BOX_DROPS_BEFORE_OBJECT; attempt++) {
		await claimed();
		await staleHeartbeat(60);
		expect(await requeueInterruptedBoxTurns()).toBe(1);
	}
	expect(await claimApiTurn(2, 10, "durable-object", chat)).not.toBeNull();
	await staleHeartbeat(200);
	expect((await sendMessage("follow-up")).outcome).toBe("queued");
	// An object's turn is never requeued ...
	expect(await requeueInterruptedBoxTurns()).toBe(0);
	// ... the sweep fails it.
	expect(await expireApiTurnLeases()).toBe(1);
	expect((await turns())[0]).toMatchObject({
		state: "failed",
		run_attempts: BOX_DROPS_BEFORE_OBJECT,
	});
	const session = await sessionRow();
	expect(session.turn_status).toBe("failed");
	expect(await userTexts()).toEqual(["risky"]);
	const error = session.items.find((item) => item.kind === "error") as
		| { message: string }
		| undefined;
	expect(error?.message).toMatch(/worker disconnected/);
	expect((await turns()).some((t) => t.state === "queued")).toBe(false);

	// The queued follow-up is not stranded: the chat is unlocked and it starts.
	expect((await deliverQueued()).map((s) => s.message)).toEqual(["follow-up"]);
	await finish(await claimed(), "ok");
	expect(await userTexts()).toEqual(["risky", "follow-up"]);
	expect(await inboxRows()).toEqual([]);
});

// Production 2026-12-29 03:20 UTC: boxes dropped one turn within two seconds
// of each claim, eleven times in eleven minutes, then it failed.
it("(6b) a turn boxes keep dropping goes to the chat's object in the same sweep, with what it saved", async () => {
	await sendMessage("keep going");
	const first = await claimed();
	const saved: ModelMessage[] = [
		{ role: "user", content: "keep going" },
		{ role: "assistant", content: "step 1 done" },
	];
	await checkpointApiTurn(first, saved, [...first.items, answerItem("step 1")]);
	await staleHeartbeat(60);
	expect(await expireApiTurnLeases()).toBe(0);
	// One lost box is ordinary (a replaced machine): another box takes it.
	expect((await claimed()).id).toBe(first.id);
	await staleHeartbeat(60);
	expect(await expireApiTurnLeases()).toBe(0);
	// Dropped twice: no box gets a third try.
	expect(await claim()).toBeNull();
	const taken = await claimApiTurn(2, 10, "durable-object", chat);
	expect(taken?.id).toBe(first.id);
	expect((await turns())[0]).toMatchObject({
		state: "running",
		run_attempts: BOX_DROPS_BEFORE_OBJECT,
		messages: saved,
	});
	// The box that lost it can write nothing.
	expect(await renewApiTurn(first)).toBe(false);
});

it("(6c) a turn on the person's own computer is never handed to an object", async () => {
	await sendMessage("local");
	await db.query("update api_turn set executor='device'");
	for (let attempt = 0; attempt < BOX_DROPS_BEFORE_OBJECT + 1; attempt++) {
		await db.query(
			"update api_turn set state='running',heartbeat_at=now()-interval '60 seconds'",
		);
		expect(await expireApiTurnLeases()).toBe(0);
	}
	const { rows } = await db.query<{ executor: string; state: string }>(
		"select executor,state from api_turn",
	);
	expect(rows).toEqual([{ executor: "device", state: "queued" }]);
});

it("(7) idempotency: the same send, delivery, finalize or abandon twice changes nothing", async () => {
	const id = randomUUID();
	await sendMessage("once", id);
	await sendMessage("once", id);
	expect(await turns()).toHaveLength(1);
	expect(await userTexts()).toEqual(["once"]);

	const turn = await claimed();
	// A replayed queue of the same message id while running stores one row.
	const waiting = userItem("later");
	const send = queuedSend(waiting);
	expect(await queueUserMessageWhileRunning(USER, chat, send)).toBe("queued");
	expect(await queueUserMessageWhileRunning(USER, chat, send)).toBe("queued");
	expect(await inboxRows()).toHaveLength(1);

	expect(await finish(turn, "done")).toBe("completed");
	const settled = await sessionRow();
	expect(await finish(turn, "done again")).toBeNull();
	expect(await abandonApiTurn(turn.id, turn.lease_id as string)).toBe(false);
	expect(await sessionRow()).toEqual(settled);

	// Delivering twice (same batch) starts one turn.
	const batch = await takeNextQueuedUserMessages(USER, chat);
	const deliver = () =>
		enqueueApiTurn({
			sessionId: chat,
			userId: USER,
			connectionId: connection,
			revision: REVISION,
			modelId: MODEL,
			routeId: MODEL,
			messages: [{ role: "user", content: "later" }] as ModelMessage[],
			items: [],
			appendItems: batch.map((s) => s.item),
			idempotencyKey: "deliver:later",
		});
	await deliver();
	await deliver();
	expect(await turns()).toHaveLength(2);
	expect(await userTexts()).toEqual(["once", "later"]);
	expect(await inboxRows()).toEqual([]);
	await finish(await claimed(), "ok");
	await expectNothingLost(["once", "later"]);
});

it("(9) production 2026-11-24: turns queued for a box that no box takes (all draining) move to the chat's object and are not left waiting", async () => {
	const stuck = randomUUID();
	const fresh = randomUUID();
	const other = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,harness) values($1,$2,'api')",
		[other, USER],
	);
	const insert = (id: string, session: string, age: string) =>
		db.query(
			`insert into api_turn(id,session_id,user_id,connection_id,model_id,connection_revision,state,executor,updated_at)
			 values($1,$2,$3,$4,$5,$6,'queued','node',now()-$7::interval)`,
			[id, session, USER, connection, MODEL, REVISION, age],
		);
	await insert(stuck, chat, "16 minutes");
	await insert(fresh, other, "5 seconds");
	expect(await reassignStrandedBoxTurns()).toBe(1);
	const rows = (
		await db.query<{ id: string; executor: string; state: string }>(
			"select id,executor,state from api_turn order by id",
		)
	).rows;
	expect(rows.find((row) => row.id === stuck)).toMatchObject({
		executor: "durable-object",
		state: "queued",
	});
	expect(rows.find((row) => row.id === fresh)?.executor).toBe("node");
	// Idempotent, and the object's admission claims it like any object turn.
	expect(await reassignStrandedBoxTurns()).toBe(0);
	const claimed = await claimApiTurn(2, 10, "durable-object", chat);
	expect(claimed?.id).toBe(stuck);
});

it("(10) production 2026-11-25 19:37: a box dies while its turn is asked to stop: the sweep settles the stop quietly, no 'worker disconnected' error, the queued message still runs", async () => {
	await sendMessage("long job");
	const first = await claimed();
	await db.query("update api_turn set cancel_requested=true where id=$1", [
		first.id,
	]);
	expect((await sendMessage("then this")).outcome).toBe("queued");
	// The box is gone: no heartbeat for over a minute.
	await staleHeartbeat(80);

	expect(await expireApiTurnLeases()).toBe(0);

	const [settled] = await turns();
	expect(settled).toMatchObject({ state: "cancelled" });
	const session = await sessionRow();
	expect(session.turn_status).toBe("idle");
	expect(JSON.stringify(session.items)).not.toMatch(/worker disconnected/);
	expect((await deliverQueued()).map((s) => s.message)).toEqual(["then this"]);
	await finish(await claimed(), "done");
	await expectNothingLost(["long job", "then this"]);
});

it("a stop ends the turn it was given in: a subagent's next message starts work without it", async () => {
	await db.query(
		`update agent_session set agent_budget='{"steps":150,"minutes":30,"tokens":2000000,"stopAtStep":41}' where id=$1`,
		[chat],
	);
	expect((await sendMessage("One more thing")).outcome).toBe("started");
	const saved = await db.query<{ agent_budget: unknown }>(
		"select agent_budget from agent_session where id=$1",
		[chat],
	);
	expect(saved.rows[0]?.agent_budget).toEqual({
		steps: 150,
		minutes: 30,
		tokens: 2_000_000,
	});
});

/** The chat becomes a helper of `lead`; `state` is what its lead's tools read. */
async function asHelper() {
	const lead = randomUUID();
	await db.exec(
		"alter table agent_session add column if not exists agent_role text",
	);
	await db.query(
		"update agent_session set parent_session_id=$2,agent_role='writer' where id=$1",
		[chat, lead],
	);
	const state = async () => {
		const { rows } = await db.query<{
			turn_status: SessionTurnStatus;
			task_state: AgentTaskStatus;
		}>("select turn_status,task_state from agent_session where id=$1", [chat]);
		const row = rows[0];
		if (!row) throw new Error("expected the helper");
		return taskStatusFromTurn(row.turn_status, row.task_state);
	};
	return { lead, state };
}

it("a helper stopped before its turn began is at rest, not working for good", async () => {
	const { state } = await asHelper();
	await sendMessage("count the entries");
	expect(await state()).toBe("working");
	await cancelApiTurn(USER, chat);
	expect(await state()).toBe("idle");
	expect((await sendMessage("again")).outcome).toBe("started");
	expect(await state()).toBe("working");
});

it("a helper whose machine died while it was stopping is at rest, not working for good", async () => {
	const { state } = await asHelper();
	await sendMessage("count the entries");
	await claimed();
	await cancelApiTurn(USER, chat);
	await staleHeartbeat(80);
	await expireApiTurnLeases();
	expect(await state()).toBe("idle");
	expect((await sendMessage("again")).outcome).toBe("started");
	expect(await state()).toBe("working");
});

it("a helper whose turn was lost is not charged for the hours until its next work", async () => {
	await asHelper();
	const HOUR = 3_600_000;
	const now = Date.now();
	const send = (text: string, startedAt: number) =>
		enqueueApiTurn({
			sessionId: chat,
			userId: USER,
			connectionId: connection,
			revision: REVISION,
			modelId: MODEL,
			routeId: MODEL,
			messages: [{ role: "user", content: text }] as ModelMessage[],
			items: [],
			appendItems: [
				{ ...userItem(text), timing: { startedAt } } as SessionItem,
			],
			idempotencyKey: text,
		});
	const minutesUsed = async () =>
		subagentBudgetCheck(
			{ steps: 150, minutes: 30, tokens: 2_000_000 },
			{
				steps: 1,
				tokens: 0,
				createdAt: new Date(now - 3 * HOUR).toISOString(),
				restedMs: restedMs((await sessionRow()).items),
			},
			now + 60_000,
		).used.minutes;

	await send("count the entries", now - 3 * HOUR);
	const lost = await claimed();
	expect(await abandonApiTurn(lost.id, lost.lease_id as string)).toBe(true);
	await send("count them again", now);
	expect(await minutesUsed()).toBeLessThan(30);
	await finish(await claimed(), "There are 2 entries.");
	expect(await minutesUsed()).toBeLessThan(30);
});

it("a writer stopped in the middle of new work keeps its machine, though its earlier work was reported long ago", async () => {
	await db.exec(`
	 alter table agent_session add column if not exists agent_role text, add column if not exists task_placement text, add column if not exists provider_ref text;
	 create table if not exists agent_task_event(child_session_id uuid,status text);`);
	await asHelper();
	await db.query(
		`update agent_session set agent_role='writer',task_placement='fork',provider_ref='fork-vm',agent_budget='{"steps":150,"minutes":30,"tokens":2000000}',
		 agent_fork=jsonb_build_object('vmId','fork-vm','bootedAt',now()-interval '2 hours','patch',null,'reportedAt',now()-interval '1 hour') where id=$1`,
		[chat],
	);
	const forksToDelete = async () =>
		(await helperForksDueForRelease(10))
			.filter((fork) => !helperForkReleaseBlocker(fork, Date.now(), 10))
			.map((fork) => fork.vmId);
	expect(await forksToDelete()).toEqual(["fork-vm"]);

	await sendMessage("now add the tests");
	const turn = await claimed();
	expect(await forksToDelete()).toEqual([]);
	await cancelApiTurn(USER, chat);
	await finalizeApiTurn(turn, "cancelled", turn.items);
	expect((await turns()).at(-1)?.state).toBe("cancelled");
	expect(await forksToDelete()).toEqual([]);
});

it("a helper stopped with its lead does not start again on what the lead had sent it", async () => {
	const { lead } = await asHelper();
	await sendMessage("count the entries");
	const turn = await claimed();
	const afterTurn = (id: string) =>
		queueUserMessageWhileRunning(
			USER,
			chat,
			queuedSend(userItem("then the lines", id), false),
		);
	expect(await afterTurn(`${lead}:next`)).toBe("queued");
	await stageServerPeerMessage(chat, "steer-1", "Message from Main: hurry");

	await stopChatAndHelpers(USER, lead);
	await finalizeApiTurn(turn, "cancelled", turn.items);

	expect(await deliverQueued()).toEqual([]);
	// The steering's own job looks here before it starts an idle helper.
	expect(await serverPeerMessageAccepted(chat, "steer-1")).toBe(true);
	expect((await sendMessage("one more thing")).outcome).toBe("started");
});

it("a helper stopped by an interrupt still starts on the message that interrupted it", async () => {
	const { lead } = await asHelper();
	await sendMessage("count the entries");
	const turn = await claimed();
	await restoreQueuedUserMessages(chat, [
		queuedSend(userItem("count the lines instead", `${lead}:now`), false),
	]);
	await stopChatAndHelpers(USER, chat, { interrupting: true });
	await finalizeApiTurn(turn, "cancelled", turn.items);
	expect((await deliverQueued()).map((send) => send.message)).toEqual([
		"count the lines instead",
	]);
});

/**
 * Production 2026-12-29: Stop while a lead was starting helpers. Those not yet
 * queued when Stop read the list started afterwards, and one that was only
 * reserved read "Starting" for good.
 */
describe("Stop while a lead is starting a helper", () => {
	const PROJECT = randomUUID();
	/** `chat` is the lead with a running turn; the helper was opened in it. */
	async function starting() {
		await db.exec(
			"alter table agent_session add column if not exists agent_role text, add column if not exists project_id uuid, add column if not exists created_at timestamptz default now(); update agent_session set agent_role=null",
		);
		await sendMessage("start two helpers");
		const turn = await claimed();
		const helper = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,project_id,parent_session_id,agent_role,task_state,turn_status,items,created_at) values($1,$2,$3,$4,'writer','draft','idle','[]',now())",
			[helper, USER, PROJECT, chat],
		);
		const queue = () =>
			enqueueApiTurn({
				sessionId: helper,
				userId: USER,
				connectionId: connection,
				revision: REVISION,
				modelId: MODEL,
				routeId: MODEL,
				messages: [{ role: "user", content: "brief" }] as ModelMessage[],
				items: [],
				appendItems: [userItem("brief", randomUUID())],
				preparedTask: true,
			});
		const reserve = () => reserveAgentTaskStart(USER, PROJECT, helper);
		const status = async () =>
			(
				await db.query<{ turn_status: string; task_state: string }>(
					"select turn_status,task_state from agent_session where id=$1",
					[helper],
				)
			).rows[0];
		const queued = async () =>
			(
				await db.query(
					"select 1 from api_turn where session_id=$1 and state in ('queued','running')",
					[helper],
				)
			).rows.length;
		return { turn, queue, reserve, status, queued };
	}

	it("one not stopped starts as before", async () => {
		const { queue, reserve, queued } = await starting();
		await reserve();
		await queue();
		expect(await queued()).toBe(1);
	});

	it("one not yet reserved never starts", async () => {
		const { reserve, status } = await starting();
		await stopChatAndHelpers(USER, chat);
		expect(await status()).toEqual({ turn_status: "idle", task_state: "idle" });
		await expect(reserve()).rejects.toThrow(/was stopped/);
		expect(await status()).toEqual({ turn_status: "idle", task_state: "idle" });
	});

	it("one reserved but not yet queued is let go at once and never queued", async () => {
		const { queue, reserve, status, queued } = await starting();
		await reserve();
		await stopChatAndHelpers(USER, chat);
		expect(await status()).toEqual({ turn_status: "idle", task_state: "idle" });
		await expect(queue()).rejects.toThrow(/was stopped/);
		expect(await queued()).toBe(0);
	});

	it("a message sent right after Stop does not let the old start through", async () => {
		const { turn, queue, reserve, queued } = await starting();
		await reserve();
		await stopChatAndHelpers(USER, chat);
		await finalizeApiTurn(turn, "cancelled", turn.items);
		await sendMessage("something else");
		await claimed();
		await expect(queue()).rejects.toThrow(/was stopped/);
		expect(await queued()).toBe(0);
	});

	it("one opened after Stop had looked rests when the stopped turn ends, even if nothing more is heard of it", async () => {
		const { turn, status } = await starting();
		await cancelApiTurn(USER, chat);
		expect((await status())?.task_state).toBe("draft");
		await finalizeApiTurn(turn, "cancelled", turn.items);
		expect(await status()).toEqual({ turn_status: "idle", task_state: "idle" });
	});

	it("a lead's turn that ends by itself leaves its helpers alone", async () => {
		const { turn, reserve, queue, status } = await starting();
		await reserve();
		await queue();
		await finish(turn, "started one");
		expect(await status()).toEqual({
			turn_status: "running",
			task_state: "working",
		});
	});
});

it("knows a chat whose newest turn the person stopped, until they send again", async () => {
	await asHelper();
	await sendMessage("start");
	expect(await lastTurnWasStopped(USER, chat)).toBe(false);
	const turn = await claimed();
	await stopChatAndHelpers(USER, chat);
	await finalizeApiTurn(turn, "cancelled", turn.items);
	expect(await lastTurnWasStopped(USER, chat)).toBe(true);
	expect(await lastTurnWasStopped(randomUUID(), chat)).toBe(false);
	await sendMessage("go on");
	expect(await lastTurnWasStopped(USER, chat)).toBe(false);
});
