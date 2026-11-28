// Model-based property test for turn leases and queued sends on PGlite: any
// interleaving of sends, claims, finishes, stale heartbeats, cancels, sweeps and
// dying deliveries keeps these true:
//   - a person's send is never refused, lost or duplicated (5399f26c, ab234946),
//   - a running turn whose owner stopped heartbeating is always replaced or
//     settled, and one with a fresh heartbeat never is (554e8e2d, 7f0879dd),
//   - a cancelled turn whose executor died settles as cancelled, not failed
//     (c0634b37),
//   - takeovers stop at MAX_BOX_TURN_TAKEOVERS (554e8e2d),
//   - an old owner can never renew or finalize after a takeover (lease identity).
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { ModelMessage } from "ai";
import { Effect } from "effect";
import fc from "fast-check";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { SessionItemId } from "../../src/domain/ids";
import type { SessionItem } from "../../src/domain/session-item";
import {
	type ApiTurn,
	claimApiTurn,
	enqueueApiTurn,
	expireApiTurnLeases,
	finalizeApiTurn,
	MAX_BOX_TURN_TAKEOVERS,
	renewApiTurn,
	requeueInterruptedBoxTurns,
} from "../../src/server/adapters/api-turns";
import {
	QUEUED_CLAIM_TTL_MS,
	type QueuedUserSend,
	queueUserMessageWhileRunning,
	restoreQueuedUserMessages,
	takeNextQueuedUserMessages,
} from "../../src/server/adapters/queued-user-messages";
import { sendQueuingBehindRace } from "../../src/server/services/send-race";
import { slowPropertyOptions } from "./support";

const holder = vi.hoisted(() => ({
	query: vi.fn(),
	connect: vi.fn(),
}));
vi.mock("../../src/server/adapters/database", () => ({
	database: () => holder,
}));
vi.mock("../../src/server/adapters/conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));
vi.mock("../../src/server/adapters/turn-history-mirror", () => ({
	mirrorTurnHistory: vi.fn(),
}));
vi.mock("../../src/server/adapters/turn-runner-boxes", () => ({
	boxRoutingFacts: vi.fn(),
	turnRunnerBoxAlive: vi.fn(async () => false),
}));
vi.mock("../../src/server/adapters/infrastructure-usage", () => ({
	assertUsageWindowsOpen: vi.fn(async () => {}),
}));
vi.mock("../../src/server/adapters/training-consent", () => ({
	trainingEligibleAtTurnStart: () => "false",
}));
vi.mock("../../src/server/adapters/conversation-recovery", () => ({
	recordConversationPoint: vi.fn(async () => {}),
	storePointMessages: vi.fn(async () => null),
	turnMessagesObject: vi.fn(() => null),
	recoveredConversation: vi.fn(async () => null),
}));
vi.mock("../../src/server/services/turn-analytics", () => ({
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

beforeAll(async () => {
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
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** A fresh chat with a ready workspace: every random case starts from here. */
async function reset() {
	tail = Promise.resolve();
	await db.exec(
		"delete from api_turn; delete from agent_peer_inbox; delete from agent_session; delete from workspace; delete from project; delete from model_connection",
	);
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
}
afterAll(async () => {
	vi.restoreAllMocks();
	await db.close();
});

const userItem = (text: string, id = randomUUID()): SessionItem =>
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
async function _claimed() {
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
const _turns = async () =>
	(
		await db.query<{
			id: string;
			state: string;
			run_attempts: number;
			messages: { content: string }[];
		}>(
			"select id,state,run_attempts,messages from api_turn order by created_at",
		)
	).rows;
const _inboxRows = async () =>
	(await db.query<{ id: string }>("select id from agent_peer_inbox")).rows;
const sessionRow = async () =>
	(
		await db.query<{ turn_status: string; items: SessionItem[] }>(
			"select turn_status,items from agent_session where id=$1",
			[chat],
		)
	).rows[0] as { turn_status: string; items: SessionItem[] };
const _texts = async () =>
	(await sessionRow()).items.map((item) => (item as { text?: string }).text);
const userTexts = async () =>
	(await sessionRow()).items
		.filter((item) => item.kind === "userMessage")
		.map((item) => (item as { text: string }).text);

type Command =
	| { readonly kind: "send" }
	| { readonly kind: "claim" }
	| { readonly kind: "finish" }
	| { readonly kind: "stale"; readonly seconds: number }
	| { readonly kind: "cancel" }
	| { readonly kind: "requeue" }
	| { readonly kind: "expire" }
	| { readonly kind: "deliver" }
	| { readonly kind: "dieAfterTake" }
	| { readonly kind: "lapse" }
	| { readonly kind: "zombie" };

const command = fc.oneof(
	{ weight: 4, arbitrary: fc.constant({ kind: "send" as const }) },
	{ weight: 3, arbitrary: fc.constant({ kind: "claim" as const }) },
	{ weight: 3, arbitrary: fc.constant({ kind: "finish" as const }) },
	{
		weight: 3,
		arbitrary: fc.record({
			kind: fc.constant("stale" as const),
			seconds: fc.constantFrom(0, 30, 60, 200),
		}),
	},
	{ weight: 1, arbitrary: fc.constant({ kind: "cancel" as const }) },
	{ weight: 2, arbitrary: fc.constant({ kind: "requeue" as const }) },
	{ weight: 2, arbitrary: fc.constant({ kind: "expire" as const }) },
	{ weight: 3, arbitrary: fc.constant({ kind: "deliver" as const }) },
	{ weight: 1, arbitrary: fc.constant({ kind: "dieAfterTake" as const }) },
	{ weight: 1, arbitrary: fc.constant({ kind: "lapse" as const }) },
	{ weight: 1, arbitrary: fc.constant({ kind: "zombie" as const }) },
) as fc.Arbitrary<Command>;

const turnRows = async () =>
	(
		await db.query<{
			id: string;
			state: string;
			lease_id: string | null;
			run_attempts: number;
			cancel_requested: boolean;
			stale: number | null;
		}>(
			"select id,state,lease_id,run_attempts,cancel_requested,extract(epoch from now()-heartbeat_at)::float as stale from api_turn order by created_at",
		)
	).rows;

async function runCommands(commands: readonly Command[]) {
	await reset();
	const sent: string[] = [];
	let owned: ApiTurn | null = null; // the turn our "box" believes it owns
	const old: ApiTurn[] = []; // owners that were replaced
	let counter = 0;
	let dead: QueuedUserSend[] = [];

	const invariants = async () => {
		// A send is never lost or duplicated: each sent text is in the chat once, or waiting once.
		const inbox = await db.query<{ message: string }>(
			"select message from agent_peer_inbox",
		);
		const waiting = inbox.rows.map((row) => row.message);
		const delivered = await userTexts();
		expect([...delivered, ...waiting].sort()).toEqual([...sent].sort());
		const turns = await turnRows();
		expect(
			turns.filter((t) => ["queued", "running"].includes(t.state)).length,
		).toBeLessThanOrEqual(1);
		for (const turn of turns)
			expect(turn.run_attempts).toBeLessThanOrEqual(MAX_BOX_TURN_TAKEOVERS);
	};

	for (const c of commands) {
		if (c.kind === "send") {
			const text = `m${++counter}`;
			const result = await sendMessage(text);
			// A person's send is never refused: it starts a turn or queues behind one.
			expect(["started", "queued"]).toContain(result.outcome);
			sent.push(text);
		} else if (c.kind === "claim") {
			const turn = await claim();
			if (turn) {
				if (owned && owned.lease_id !== turn.lease_id) old.push(owned);
				owned = turn;
			}
		} else if (c.kind === "finish") {
			const [running] = (await turnRows()).filter((t) => t.state === "running");
			if (owned && running?.lease_id === owned.lease_id) {
				await finish(owned, "ok");
				owned = null;
			}
		} else if (c.kind === "stale") {
			await staleHeartbeat(c.seconds);
		} else if (c.kind === "cancel") {
			await db.query(
				"update api_turn set cancel_requested=true where state='running'",
			);
		} else if (c.kind === "requeue" || c.kind === "expire") {
			const before = await turnRows();
			if (c.kind === "requeue") await requeueInterruptedBoxTurns();
			else await expireApiTurnLeases();
			const after = await turnRows();
			for (const turn of before) {
				const now = after.find((t) => t.id === turn.id);
				if (turn.state !== "running") continue;
				const isStale = (turn.stale ?? 0) > 45;
				if (!isStale) {
					// A fresh heartbeat is never taken over.
					expect(now?.state).toBe("running");
					expect(now?.lease_id).toBe(turn.lease_id);
				} else if (c.kind === "expire") {
					// A dead owner is always replaced or settled.
					expect(now?.state).not.toBe("running");
					if (turn.cancel_requested) expect(now?.state).toBe("cancelled");
					else if (turn.run_attempts < MAX_BOX_TURN_TAKEOVERS)
						expect(now?.state).toBe("queued");
					else expect(now?.state).toBe("failed");
				}
			}
			if (c.kind === "expire") {
				// Nothing is left running on a stale heartbeat.
				for (const turn of after)
					if (turn.state === "running")
						expect(turn.stale ?? 0).toBeLessThanOrEqual(45);
			}
		} else if (c.kind === "deliver") {
			await deliverQueued().catch(() => []);
		} else if (c.kind === "dieAfterTake") {
			dead = await takeNextQueuedUserMessages(USER, chat);
		} else if (c.kind === "lapse") {
			await lapseClaims();
			if (dead.length) await restoreQueuedUserMessages(chat, dead);
			dead = [];
		} else if (c.kind === "zombie") {
			// An owner that was replaced can neither renew nor settle.
			const previous = old[old.length - 1];
			if (previous) {
				const before = await turnRows();
				expect(await renewApiTurn(previous)).toBe(false);
				await finalizeApiTurn(previous, "completed", [...previous.items]).catch(
					() => undefined,
				);
				const after = await turnRows();
				expect(after.map((t) => [t.id, t.state, t.lease_id])).toEqual(
					before.map((t) => [t.id, t.state, t.lease_id]),
				);
			}
		}
		await invariants();
	}
}

it("a send is never lost or duplicated, a dead owner is always replaced and a fresh one never, a cancelled dead turn settles cancelled, takeovers stop at the limit, and an old owner is fenced out", async () => {
	await fc.assert(
		fc.asyncProperty(fc.array(command, { maxLength: 26 }), runCommands),
		slowPropertyOptions({ numRuns: 60 }),
	);
}, 120_000);

// The named histories of the fixes, so they run whatever the random seed does.
const send = { kind: "send" } as const;
const claimCmd = { kind: "claim" } as const;
it.each([
	[
		"554e8e2d: takeovers stop at the limit and the turn then fails",
		[
			send,
			...Array.from({ length: MAX_BOX_TURN_TAKEOVERS + 1 }, () => [
				claimCmd,
				{ kind: "stale", seconds: 200 } as const,
				{ kind: "expire" } as const,
			]).flat(),
		],
	],
	[
		"c0634b37: a cancelled turn whose executor died settles cancelled",
		[
			send,
			claimCmd,
			{ kind: "cancel" },
			{ kind: "stale", seconds: 200 },
			{ kind: "expire" },
		],
	],
	[
		"7f0879dd: a fresh heartbeat is never taken over",
		[
			send,
			claimCmd,
			{ kind: "stale", seconds: 30 },
			{ kind: "expire" },
			{ kind: "requeue" },
		],
	],
	[
		"5399f26c: a delivery that dies after taking loses nothing",
		[
			send,
			claimCmd,
			send,
			{ kind: "finish" },
			{ kind: "dieAfterTake" },
			{ kind: "lapse" },
			{ kind: "deliver" },
		],
	],
	[
		"ab234946: a send racing a running turn is queued and delivered in order",
		[
			send,
			claimCmd,
			send,
			send,
			{ kind: "finish" },
			{ kind: "deliver" },
			claimCmd,
			{ kind: "finish" },
			{ kind: "deliver" },
		],
	],
	[
		"lease identity: a replaced owner cannot renew or settle",
		[
			send,
			claimCmd,
			{ kind: "stale", seconds: 200 },
			{ kind: "requeue" },
			claimCmd,
			{ kind: "zombie" },
		],
	],
] as [string, Command[]][])("%s", async (_name, commands) => {
	await runCommands(commands);
});
