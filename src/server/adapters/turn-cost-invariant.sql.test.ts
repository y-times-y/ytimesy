import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { ModelMessage } from "ai";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";

/**
 * THE INVARIANT for a turn's own writes (docs/transcript-storage.md): the bytes
 * the database writes for a send (enqueue), a recovery point, a checkpoint and a
 * finalize depend on what the turn writes, not on how long the chat or the
 * model history already is. Measured as WAL on PGlite with EVERY real migration
 * and the REAL adapter functions, on chats of 10, 1,000 and 100,000 items (the
 * model history one message per ten items, up to 10,000 messages), plus the
 * correctness of the same statements: a crash between steps, a fenced (stale)
 * writer, a stop.
 *
 * Before this change (origin/main, Docker Postgres, 100,000 items, 17 MB):
 * enqueue 28.7 MB of WAL, checkpoint 5.3 MB, finalize 28.9 MB.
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
vi.mock("./turn-start", () => ({
	startQueuedTurnsDirectly: vi.fn(async () => true),
}));
vi.mock("./after-response", () => ({ startAfterResponse: () => false }));

const SIZES = [10, 1_000, 100_000] as const;
const user = "invariant-user";
const project = randomUUID();
const workspace = randomUUID();
const connection = randomUUID();
const revision = randomUUID();
const model = "invariant-model";
let db: PGlite;
let turns: typeof import("./api-turns");
let recovery: typeof import("./conversation-recovery");

const message = (n: number): ModelMessage =>
	({
		role: n % 2 ? "assistant" : "user",
		content: [{ type: "text", text: `m${n} ${"x".repeat(200)}${n * 7919}` }],
	}) as ModelMessage;
const item = (id: string, text: string, kind = "agentMessage") =>
	({ kind, id, text }) as unknown as SessionItem;

async function run(sql: string, values?: unknown[]) {
	if (values === undefined && /;\s*\S/.test(sql)) {
		const results = await db.exec(sql);
		return Object.assign(results.at(-1) ?? { rows: [] }, { rowCount: 0 });
	}
	const result = await db.query(sql, values);
	return { ...result, rowCount: result.affectedRows ?? result.rows.length };
}

beforeAll(async () => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubEnv("YTIMESY_MODEL_EXECUTION_TARGET", "durable-object");
	db = new PGlite();
	await db.exec(
		"create role anon; create role authenticated; create role service_role;",
	);
	const directory = "supabase/migrations";
	for (const file of readdirSync(directory)
		.filter((name) => /^\d{14}_.+\.sql$/.test(name))
		.sort())
		await db.exec(readFileSync(`${directory}/${file}`, "utf8"));
	holder.query.mockImplementation(run);
	holder.connect.mockImplementation(async () => ({
		query: (sql: string, values?: unknown[]) =>
			values ? run(sql, values) : db.exec(sql),
		release: () => {},
	}));
	await db.query(
		`insert into auth_user(id,name,email,"emailVerified") values($1,$1,$1||'@invariant.invalid',true)`,
		[user],
	);
	await db.query(
		"insert into project(id,user_id,repository_id,installation_id,full_name,branch) values($1,$2,1,1,'invariant/repo','main')",
		[project, user],
	);
	await db.query(
		"insert into workspace(id,user_id,project_id,status) values($1,$2,$3,'ready')",
		[workspace, user, project],
	);
	await db.query(
		"insert into model_connection(id,user_id,provider,label,base_url,sealed_credential,revision) values($1,$2,'openai','x','https://api.invalid/v1','sealed',$3)",
		[connection, user, revision],
	);
	turns = await import("./api-turns");
	recovery = await import("./conversation-recovery");
}, 300_000);
afterAll(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await db.close();
});

const lsn = async () =>
	Number(
		(
			await db.query<{ n: string }>(
				"select (pg_current_wal_lsn() - '0/0'::pg_lsn)::text n",
			)
		).rows[0].n,
	);
const wal = async (write: () => Promise<unknown>) => {
	await db.exec("checkpoint");
	const before = await lsn();
	await write();
	return (await lsn()) - before;
};

async function chatOf(size: number, messageCount = 20) {
	const id = randomUUID();
	await db.query(
		`insert into agent_session(id,user_id,project_id,workspace_id,harness,status,title,listed_model_id,items)
		 select $1,$2,$3,$4,'api','ready','invariant',$5,
		  coalesce((select jsonb_agg(case when n%10=0 then jsonb_build_object('kind','userMessage','id','i'||n,'text',md5(n||'a')||md5(n||'b')||md5(n||'c'))
		   else jsonb_build_object('kind','agentMessage','id','i'||n,'text',md5(n||'a')||md5(n||'b')||md5(n||'c')) end order by n)
		   from generate_series(0,$6::int-1) n),'[]'::jsonb)`,
		[id, user, project, workspace, model, size],
	);
	return {
		id,
		messages: Array.from({ length: messageCount }, (_, n) => message(n)),
	};
}

/** A queued, claimed turn on the chat, as a Durable Object (or a box) runs it. */
async function startTurn(
	chat: { id: string; messages: ModelMessage[] },
	label: string,
	base?: Awaited<ReturnType<typeof turns.previousTurnHistory>>,
) {
	const first = item(`${label}-u`, `question ${label}`, "userMessage");
	const sent = [...chat.messages, message(900_000)];
	await turns.enqueueApiTurn({
		sessionId: chat.id,
		userId: user,
		connectionId: connection,
		revision,
		modelId: model,
		routeId: "route",
		messages: base?.base ? [message(900_000)] : sent,
		items: [],
		appendItems: [first],
		idempotencyKey: randomUUID(),
		...(base?.base ? { base: base.base } : {}),
	});
	const claimed = await turns.claimApiTurn(64, 1000, "durable-object", chat.id);
	if (!claimed) throw new Error("not claimed");
	chat.messages = sent;
	return {
		first,
		turn: { ...claimed, items: [], items_from: first.id } as never,
		leaseId: claimed.lease_id as string,
	};
}

const effective = async (id: string) =>
	(
		await db.query<{ items: { id: string }[] }>(
			"select agent_session_effective_items(s) as items from agent_session s where id=$1",
			[id],
		)
	).rows[0].items.map((entry) => entry.id);
const rowIds = async (id: string) =>
	(
		await db.query<{ item_id: string }>(
			"select item_id from agent_session_item where session_id=$1 order by position",
			[id],
		)
	).rows.map((row) => row.item_id);
const bytes = (values: number[]) => values.map(Math.round);
const independent = (values: number[]) => {
	// A 10,000x longer chat costs no more than ~2x (a checkpoint before each
	// measurement makes every touched page a full-page image, and a deeper
	// index touches more pages) plus a few KB; the legacy writes were x1,000.
	expect(values[2]).toBeLessThan(values[0] * 2 + 8_000);
	for (const value of values) expect(value).toBeLessThan(131_072);
};

it("enqueue, recovery point, progress, checkpoint and finalize write O(the turn's data) on chats of 10, 1,000 and 100,000 items", async () => {
	const cost: Record<string, number[]> = {
		enqueue: [],
		progress: [],
		checkpoint: [],
		finalize: [],
	};
	for (const size of SIZES) {
		const chat = await chatOf(size);
		// Two turns: the second continues the first (a base), like every send after the first.
		for (const round of ["a", "b"]) {
			const history =
				round === "b"
					? await turns.previousTurnHistory(user, chat.id, model, revision)
					: null;
			let started: Awaited<ReturnType<typeof startTurn>> | undefined;
			const enqueue = await wal(async () => {
				started = await startTurn(chat, `${size}${round}`, history);
			});
			if (!started) throw new Error("no turn");
			const { first, turn } = started;
			let own: SessionItem[] = [first];
			const progress: number[] = [];
			const checkpoint: number[] = [];
			for (let step = 1; step <= 3; step++) {
				own = [...own, item(`${size}${round}-a${step}`, `answer ${step}`)];
				progress.push(await wal(() => turns.publishApiTurnProgress(turn, own)));
				chat.messages = [...chat.messages, message(1_000 + step)];
				checkpoint.push(
					await wal(() => turns.checkpointApiTurn(turn, chat.messages, own)),
				);
			}
			const finalize = await wal(() =>
				turns.finalizeApiTurn(turn, "completed", own, chat.messages),
			);
			// The second round is the steady state (the first has no base to continue).
			if (round === "b") {
				cost.enqueue.push(enqueue);
				cost.progress.push(progress[2]);
				cost.checkpoint.push(checkpoint[2]);
				cost.finalize.push(finalize);
			}
			expect(await effective(chat.id)).toEqual(await rowIds(chat.id));
			expect((await effective(chat.id)).slice(-own.length)).toEqual(
				own.map((entry) => entry.id),
			);
		}
	}
	for (const [name, values] of Object.entries(cost)) {
		process.stdout.write(
			`WAL bytes per ${name} on chats of ${SIZES.join(" / ")} items: ${bytes(values).join(" / ")}\n`,
		);
		independent(values);
	}
}, 600_000);

it("a recovery point is a pointer: its bytes do not grow with the chat and it restores the transcript before the message", async () => {
	const written: number[] = [];
	for (const size of SIZES) {
		const chat = await chatOf(size);
		const message1 = item(`p${size}-u`, "ask", "userMessage");
		const bytesOfPoint = await wal(async () => {
			await db.query("begin");
			await recovery.recordConversationPoint(
				{ query: (sql: string, values?: unknown[]) => db.query(sql, values) },
				{
					userId: user,
					sessionId: chat.id,
					items: [],
					appendItems: [message1],
					messages: [message(1), message(2)],
					messagesUnknown: true,
					modelId: model,
					routeId: "route",
					revision,
				},
			);
			await db.query("select agent_session_append_rows($1,$2::jsonb)", [
				chat.id,
				JSON.stringify([message1]),
			]);
			await db.query("commit");
		});
		written.push(bytesOfPoint);
		const stored = await db.query<{ n: number }>(
			"select octet_length(response::text) as n from agent_task_command_receipt where parent_session_id=$1",
			[chat.id],
		);
		expect(stored.rows[0].n).toBeLessThan(2_000);
		const point = await recovery.conversationPoint(user, chat.id, message1.id);
		expect(point?.items).toHaveLength(size);
		expect(point?.userMessageId).toBe(message1.id);
	}
	independent(written);
}, 300_000);

it("checkpoint and finalize write O(new messages) on a model history of 10, 1,000 and 10,000 messages", async () => {
	const checkpoint: number[] = [];
	const finalize: number[] = [];
	for (const count of [10, 1_000, 10_000]) {
		const chat = await chatOf(100, count);
		const { first, turn } = await startTurn(chat, `m${count}`);
		const own = [first, item(`m${count}-a`, "answer")];
		// The first checkpoint of this process writes the whole history once.
		await turns.checkpointApiTurn(turn, chat.messages, own);
		chat.messages = [...chat.messages, message(5_001)];
		checkpoint.push(
			await wal(() => turns.checkpointApiTurn(turn, chat.messages, own)),
		);
		chat.messages = [...chat.messages, message(5_002)];
		finalize.push(
			await wal(() =>
				turns.finalizeApiTurn(turn, "completed", own, chat.messages),
			),
		);
		const saved = await db.query<{ n: number; last: string }>(
			"select api_turn_message_count(t) as n, api_turn_effective_messages(t)->-1->'content'->0->>'text' as last from api_turn t where session_id=$1",
			[chat.id],
		);
		expect(saved.rows[0].n).toBe(count + 3);
		expect(saved.rows[0].last).toContain("m5002");
	}
	independent(checkpoint);
	independent(finalize);
}, 300_000);

it("a writer that lost its lease writes nothing: the rows, the messages and the chat stay as they were", async () => {
	const chat = await chatOf(1_000);
	const { first, turn } = await startTurn(chat, "fenced");
	const own = [first, item("fenced-a", "answer")];
	await turns.publishApiTurnProgress(turn, own);
	await turns.checkpointApiTurn(turn, chat.messages, own);
	const before = {
		rows: await rowIds(chat.id),
		eff: await effective(chat.id),
		messages: (
			await db.query<{ m: unknown }>(
				"select api_turn_effective_messages(t) as m from api_turn t where session_id=$1",
				[chat.id],
			)
		).rows[0].m,
	};
	const stale = { ...(turn as object), lease_id: randomUUID() } as never;
	await expect(
		turns.publishApiTurnProgress(stale, [...own, item("late", "late")]),
	).rejects.toThrow(/lease was lost/);
	await expect(
		turns.checkpointApiTurn(stale, [...chat.messages, message(7)], [...own]),
	).rejects.toThrow(/lease was lost/);
	expect(
		await turns.finalizeApiTurn(stale, "completed", [...own], chat.messages),
	).toBeNull();
	expect(await rowIds(chat.id)).toEqual(before.rows);
	expect(await effective(chat.id)).toEqual(before.eff);
	expect(
		(
			await db.query<{ m: unknown }>(
				"select api_turn_effective_messages(t) as m from api_turn t where session_id=$1",
				[chat.id],
			)
		).rows[0].m,
	).toEqual(before.messages);
	const status = await db.query<{ turn_status: string }>(
		"select turn_status from agent_session where id=$1",
		[chat.id],
	);
	expect(status.rows[0].turn_status).toBe("running");
}, 120_000);

it("a send that crashes between its statements leaves nothing: no turn, no row, the chat as it was", async () => {
	const chat = await chatOf(1_000);
	const before = await effective(chat.id);
	const crashing = {
		query: (sql: string, values?: unknown[]) => {
			if (/agent_session_append_rows/.test(sql))
				return Promise.reject(new Error("connection lost"));
			return values ? run(sql, values) : db.exec(sql);
		},
		release: () => {},
	};
	holder.connect.mockImplementationOnce(async () => crashing);
	await expect(
		turns.enqueueApiTurn({
			sessionId: chat.id,
			userId: user,
			connectionId: connection,
			revision,
			modelId: model,
			routeId: "route",
			messages: [message(1)],
			items: [],
			appendItems: [item("crash-u", "ask", "userMessage")],
			idempotencyKey: randomUUID(),
		}),
	).rejects.toThrow("connection lost");
	// The adapter rolled the transaction back (PGlite has one session: begin/rollback are real).
	expect(await effective(chat.id)).toEqual(before);
	expect(
		(await db.query("select 1 from api_turn where session_id=$1", [chat.id]))
			.rows,
	).toHaveLength(0);
	expect(
		(
			await db.query<{ turn_status: string }>(
				"select turn_status from agent_session where id=$1",
				[chat.id],
			)
		).rows[0].turn_status,
	).not.toBe("running");
}, 120_000);

it("a send with the same idempotency key twice appends its message once", async () => {
	const chat = await chatOf(100);
	const key = randomUUID();
	const send = () =>
		turns.enqueueApiTurn({
			sessionId: chat.id,
			userId: user,
			connectionId: connection,
			revision,
			modelId: model,
			routeId: "route",
			messages: [message(1)],
			items: [],
			appendItems: [item("once-u", "ask", "userMessage")],
			idempotencyKey: key,
		});
	await send();
	await send();
	expect(
		(await effective(chat.id)).filter((id) => id === "once-u"),
	).toHaveLength(1);
	expect(await rowIds(chat.id)).toEqual(await effective(chat.id));
}, 120_000);

it("a stop: the turn finalizes cancelled with the items it had, and the next send continues after them", async () => {
	const chat = await chatOf(1_000);
	const { first, turn } = await startTurn(chat, "stop");
	const own = [first, item("stop-a", "partial")];
	await turns.publishApiTurnProgress(turn, own);
	await db.query(
		"update api_turn set cancel_requested=true where session_id=$1",
		[chat.id],
	);
	// A checkpoint after the stop is refused (the lease query requires no stop) ...
	await expect(
		turns.checkpointApiTurn(turn, chat.messages, own),
	).rejects.toThrow(/lease was lost/);
	// ... and the finalize settles it as cancelled, once.
	expect(
		await turns.finalizeApiTurn(turn, "completed", own, chat.messages),
	).toBe("cancelled");
	const status = await db.query<{ turn_status: string }>(
		"select turn_status from agent_session where id=$1",
		[chat.id],
	);
	expect(status.rows[0].turn_status).toBe("idle");
	const after = await effective(chat.id);
	expect(after.slice(-2)).toEqual(["stop-u", "stop-a"]);
	// The next send appends after the stopped turn's items.
	const next = await startTurn(chat, "after");
	expect((await effective(chat.id)).slice(-3)).toEqual([
		"stop-u",
		"stop-a",
		"after-u",
	]);
	expect(next.first.id).toBe("after-u");
}, 120_000);

it("what the chat waits on follows the rows: a turn that ends on a question waits on the user until the next send", async () => {
	const chat = await chatOf(1_000);
	const waiting = async () =>
		(
			await db.query<{ waiting_on: string | null }>(
				"select waiting_on from agent_session where id=$1",
				[chat.id],
			)
		).rows[0].waiting_on;
	const { first, turn } = await startTurn(chat, "ask");
	expect(await waiting()).toBeNull();
	const asked = [
		first,
		{ kind: "userQuestion", id: "ask-q", question: "which?" } as never,
	];
	await turns.finalizeApiTurn(turn, "completed", asked, chat.messages);
	expect(await waiting()).toBe("question");
	await startTurn(chat, "answer");
	expect(await waiting()).toBeNull();
}, 120_000);
