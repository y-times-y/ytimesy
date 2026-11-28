// Model-based property test for queued messages on PGlite: a waiting message
// is never lost, never duplicated and delivered in order, under any
// interleaving of queue, take, delivery, restore, lapsing claims and races.
//
// Fix commits: 5399f26c (a queued message is never lost between being taken
// and its turn existing: taking only claims it), 554e8e2d (a restore never
// re-inserts a delivered message), ab234946 (a send that lost the race to a
// wake is queued behind it, released, not refused).
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Exit } from "effect";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TURN_ALREADY_RUNNING } from "../../src/domain/api-turn-failure";
import { SessionItemId } from "../../src/domain/ids";
import { sendQueuingBehindRace } from "../../src/server/services/send-race";
import { propertyOptions, slowPropertyOptions } from "./support";

let db: PGlite;
vi.mock("../../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string, values: unknown[]) => {
			const result = await db.query(sql, values);
			return { ...result, rowCount: result.affectedRows || result.rows.length };
		},
	}),
}));
vi.mock("../../src/server/adapters/conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));

const {
	QUEUED_CLAIM_TTL_MS,
	queueUserMessageWhileRunning,
	restoreQueuedUserMessages,
	takeNextQueuedUserMessages,
} = await import("../../src/server/adapters/queued-user-messages");
type QueuedUserSend =
	import("../../src/server/adapters/queued-user-messages").QueuedUserSend;

const USER = "alice";

beforeAll(async () => {
	db = new PGlite();
	await db.exec(`create table agent_session(id uuid primary key,user_id text,items jsonb not null default '[]',turn_status text default 'idle');
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb,accepted boolean not null default false,created_at timestamptz default clock_timestamp());`);
});
afterAll(async () => {
	await db.close();
});

type Command =
	| { readonly kind: "queue"; readonly released: boolean }
	| { readonly kind: "setRunning"; readonly running: boolean }
	| { readonly kind: "take"; readonly limit: number }
	| { readonly kind: "deliver"; readonly batch: number }
	| { readonly kind: "restore"; readonly batch: number }
	| { readonly kind: "requeue"; readonly batch: number }
	| { readonly kind: "lapse" };

const command = fc.oneof(
	fc.record({ kind: fc.constant("queue" as const), released: fc.boolean() }),
	fc.record({
		kind: fc.constant("setRunning" as const),
		running: fc.boolean(),
	}),
	fc.record({
		kind: fc.constant("take" as const),
		limit: fc.integer({ min: 1, max: 3 }),
	}),
	fc.record({ kind: fc.constant("deliver" as const), batch: fc.nat(6) }),
	fc.record({ kind: fc.constant("restore" as const), batch: fc.nat(6) }),
	fc.record({ kind: fc.constant("requeue" as const), batch: fc.nat(6) }),
	fc.constant({ kind: "lapse" as const }),
) as fc.Arbitrary<Command>;

const inboxIdOf = (id: string) => `queued-user:${id}`;

describe("queued messages never lost, duplicated or reordered (5399f26c, 554e8e2d, ab234946)", () => {
	const run = async (commands: readonly Command[]) => {
		await db.exec("delete from agent_peer_inbox; delete from agent_session");
		const chat = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,turn_status) values($1,$2,'running')",
			[chat, USER],
		);
		// The model: the waiting list in order with live-claim flags, the transcript, the batches taken.
		let running = true;
		const inbox: { id: string; claimed: boolean }[] = [];
		const delivered: string[] = [];
		const sent: string[] = [];
		const batches: QueuedUserSend[][] = [];
		let counter = 0;

		const send = (released: boolean): QueuedUserSend => {
			const id = randomUUID();
			return {
				item: {
					kind: "userMessage",
					id: SessionItemId(id),
					text: `m${++counter}`,
				},
				message: `m${counter}`,
				harnessId: "api",
				modelId: "connection|model",
				released,
			};
		};
		const check = async () => {
			const rows = await db.query<{ id: string }>(
				"select id from agent_peer_inbox order by created_at,id",
			);
			expect(rows.rows.map((r) => r.id)).toEqual(
				inbox.map((r) => inboxIdOf(r.id)),
			);
			const session = await db.query<{ items: { id: string }[] }>(
				"select items from agent_session where id=$1",
				[chat],
			);
			expect(session.rows[0]?.items.map((i) => i.id)).toEqual(delivered);
			// Never lost, never duplicated: every sent message is waiting xor delivered, once.
			for (const id of sent) {
				const where =
					inbox.filter((r) => r.id === id).length +
					delivered.filter((d) => d === id).length;
				expect(where).toBe(1);
			}
		};

		for (const c of commands) {
			if (c.kind === "queue") {
				const message = send(c.released);
				const result = await queueUserMessageWhileRunning(USER, chat, message);
				if (running) {
					expect(result).toBe("queued");
					sent.push(message.item.id);
					inbox.push({ id: message.item.id, claimed: false });
				} else expect(result).toBe("not-running");
			} else if (c.kind === "setRunning") {
				running = c.running;
				await db.query("update agent_session set turn_status=$2 where id=$1", [
					chat,
					running ? "running" : "idle",
				]);
			} else if (c.kind === "take") {
				const taken = await takeNextQueuedUserMessages(USER, chat, c.limit);
				const blocked = running || inbox.some((r) => r.claimed);
				const expected = blocked
					? []
					: inbox.slice(0, c.limit).map((r) => r.id);
				expect(taken.map((t) => t.item.id)).toEqual(expected);
				for (const row of inbox)
					if (expected.includes(row.id)) row.claimed = true;
				if (taken.length) batches.push(taken);
			} else if (c.kind === "lapse") {
				await db.query(
					`update agent_peer_inbox set queued_send=jsonb_set(queued_send,'{claimedAt}',to_jsonb((extract(epoch from now())*1000)::bigint - ${QUEUED_CLAIM_TTL_MS + 1000})) where queued_send ? 'claimedAt'`,
				);
				for (const row of inbox) row.claimed = false;
			} else {
				const batch = batches[c.batch % Math.max(1, batches.length)];
				if (!batch) continue;
				const ids: string[] = batch.map((s) => s.item.id);
				if (c.kind === "deliver") {
					// The turn's own transaction: it deletes the rows and holds the items.
					if (!ids.every((id) => inbox.some((r) => r.id === id))) continue;
					for (const id of ids) {
						await db.query("delete from agent_peer_inbox where id=$1", [
							inboxIdOf(id),
						]);
						await db.query(
							"update agent_session set items = items || jsonb_build_array(jsonb_build_object('kind','userMessage','id',$2::text)) where id=$1",
							[chat, id],
						);
						inbox.splice(
							inbox.findIndex((r) => r.id === id),
							1,
						);
						delivered.push(id);
					}
				} else if (c.kind === "restore") {
					// A late restore from a slow or dead delivery: harmless when the
					// turn exists, a lifted claim otherwise.
					await restoreQueuedUserMessages(chat, batch);
					for (const row of inbox)
						if (ids.includes(row.id)) row.claimed = false;
				} else if (
					running &&
					ids.every((id) => inbox.some((r) => r.id === id))
				) {
					// ab234946: the delivery lost the race to a wake and re-queues the
					// message behind it, released; the claim is gone, the place stays.
					for (const message of batch) {
						expect(
							await queueUserMessageWhileRunning(USER, chat, {
								...message,
								released: true,
							}),
						).toBe("queued");
						const row = inbox.find((r) => r.id === message.item.id);
						if (row) row.claimed = false;
					}
				}
			}
			await check();
		}
	};

	it("matches a queue model under any interleaving of queue, take, deliver, restore, requeue, lapse and running changes", async () => {
		await fc.assert(
			fc.asyncProperty(fc.array(command, { maxLength: 24 }), run),
			slowPropertyOptions({ numRuns: 400 }),
		);
	}, 120_000);

	// The named histories of the fixes, so they run whatever the random seed does.
	const q = { kind: "queue", released: false } as const;
	const idle = { kind: "setRunning", running: false } as const;
	const busy = { kind: "setRunning", running: true } as const;
	const take = (limit: number) => ({ kind: "take", limit }) as const;
	it.each([
		[
			"5399f26c: a taken message stays in the chat until its turn exists",
			[q, idle, take(1), take(1), { kind: "lapse" }, take(1)],
		],
		[
			"554e8e2d: a late restore of a delivered message inserts nothing",
			[
				q,
				idle,
				take(1),
				{ kind: "deliver", batch: 0 },
				{ kind: "restore", batch: 0 },
			],
		],
		[
			"a failed start puts the message back ahead of later ones",
			[q, q, idle, take(1), { kind: "restore", batch: 0 }, take(3)],
		],
		[
			"ab234946: losing the race to a wake re-queues behind it and the next drain takes it",
			[
				q,
				idle,
				take(1),
				busy,
				{ kind: "requeue", batch: 0 },
				idle,
				take(1),
				{ kind: "deliver", batch: 1 },
			],
		],
		[
			"oldest first with a limit smaller than the queue",
			[q, q, q, idle, take(2), { kind: "deliver", batch: 0 }, take(2)],
		],
	] as [string, Command[]][])("%s", async (_name, commands) => {
		await run(commands);
	});
});

// ab234946: only the "a turn started first" refusal is queued; anything else
// is left as it was, and a send is never queued where queueing is not allowed.
describe("a send that lost the race to a wake (ab234946)", () => {
	const refusal = (depth: number) => {
		let error: unknown = new Error(TURN_ALREADY_RUNNING);
		for (let i = 0; i < depth; i++)
			error = Object.assign(new Error(`wrap ${i}`), { cause: error });
		return error;
	};
	const run = <A>(effect: Effect.Effect<A>) => Effect.runPromiseExit(effect);

	it("queues behind the wake whatever wraps the refusal, and keeps any other failure", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: 4 }),
				fc.boolean(),
				fc.string({ maxLength: 20 }),
				async (depth, allowed, other) => {
					fc.pre(!other.includes(TURN_ALREADY_RUNNING));
					const queued = vi.fn(async () => "queued" as const);
					const raced = await run(
						sendQueuingBehindRace(
							Effect.die(refusal(depth)) as Effect.Effect<string>,
							allowed ? queued : null,
						),
					);
					if (allowed) {
						expect(Exit.isSuccess(raced)).toBe(true);
						expect(queued).toHaveBeenCalledTimes(1);
					} else {
						expect(Exit.isFailure(raced)).toBe(true);
						expect(queued).not.toHaveBeenCalled();
					}
					const unrelated = vi.fn(async () => "queued" as const);
					const kept = await run(
						sendQueuingBehindRace(
							Effect.die(new Error(other)) as Effect.Effect<string>,
							unrelated,
						),
					);
					expect(Exit.isFailure(kept)).toBe(true);
					expect(unrelated).not.toHaveBeenCalled();
				},
			),
			propertyOptions({ numRuns: 10 }),
		);
	});

	it("a send whose queueing fails or declines stays failed rather than silently succeeding", async () => {
		for (const queueBehind of [
			async () => null,
			async () => {
				throw new Error("db down");
			},
		]) {
			const exit = await run(
				sendQueuingBehindRace(
					Effect.die(refusal(1)) as Effect.Effect<string>,
					queueBehind as () => Promise<string | null>,
				),
			);
			expect(Exit.isFailure(exit)).toBe(true);
		}
		expect(
			await run(
				sendQueuingBehindRace(Effect.succeed("sent"), async () => "queued"),
			),
		).toEqual(Exit.succeed("sent"));
	});
});
