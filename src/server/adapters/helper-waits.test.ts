import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	CHAT_WAKE_LIMITS,
	chatWakeQueueText,
	parseWakeCreate,
} from "#/domain/chat-wake";
import {
	activeWakes,
	cancelWake,
	claimDueWakes,
	createWake,
	settleWake,
	treeWakes,
} from "./chat-wakes";
import {
	chatWakeDb,
	HELPER,
	HELPERS_HELPER,
	OTHER_CHAT,
	WAKE_CHAT,
	WAKE_USER,
} from "./chat-wakes-test-db";
import { pgliteDatabase } from "./crew-hub-test-db";
import {
	commandWakesOfTree,
	endHelperWaits,
	helperWaitingNow,
	helperWakes,
	parkHelper,
	strandedHelpers,
} from "./helper-waits";

const held = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("./database", () => ({ database: () => held.database }));

const MINUTE = 60_000;
const start = Date.UTC(2026, 11, 26, 12);
let db: PGlite;
beforeEach(async () => {
	db = await chatWakeDb();
	held.database = pgliteDatabase(db);
});
afterEach(() => db.close());

const make = (sessionId: string, inMinutes = 10, now = start) => {
	const parsed = parseWakeCreate(
		{ reason: "the CI run", time: { inMinutes } },
		{ now, timezone: null },
	);
	if (!parsed.ok || parsed.kind !== "stored") throw new Error("not stored");
	return createWake({
		userId: WAKE_USER,
		sessionId,
		draft: parsed.draft,
		timezone: "UTC",
		repositoryId: null,
		tokenHash: null,
		now,
	});
};
const state = async (id: string) =>
	(
		await db.query<{ task_state: string; task_summary: string | null }>(
			"select task_state,task_summary from agent_session where id=$1",
			[id],
		)
	).rows[0];
/** The helper's turn is over, as finalize leaves it. */
const ended = (id: string) =>
	db.query(
		"update agent_session set turn_status='completed',task_state='done' where id=$1",
		[id],
	);
const parked = async (id: string) => {
	await ended(id);
	await parkHelper(id, "Waiting for the CI run");
};

it("keeps a helper's wake for the helper, and shows the whole tree's on the chat's page", async () => {
	expect((await make(HELPERS_HELPER)).ok).toBe(true);
	expect((await make(WAKE_CHAT, 10, start + 1)).ok).toBe(true);
	expect(await activeWakes(WAKE_USER, HELPER)).toEqual([]);
	expect(await activeWakes(WAKE_USER, HELPERS_HELPER)).toHaveLength(1);
	expect(await activeWakes(WAKE_USER, WAKE_CHAT)).toHaveLength(1);
	const shown = await treeWakes(WAKE_USER, WAKE_CHAT);
	expect(shown.map((wake) => wake.helperId)).toEqual([
		HELPERS_HELPER,
		undefined,
	]);
	expect(await treeWakes(WAKE_USER, OTHER_CHAT)).toEqual([]);
});

it("counts helpers' wakes with their chat's, so helpers never multiply the limit", async () => {
	for (let n = 0; n < CHAT_WAKE_LIMITS.activePerChat; n++)
		expect(
			(await make([WAKE_CHAT, HELPER, HELPERS_HELPER][n % 3] as string)).ok,
		).toBe(true);
	for (const id of [WAKE_CHAT, HELPER, HELPERS_HELPER])
		expect(await make(id)).toMatchObject({ ok: false });
	expect((await make(OTHER_CHAT)).ok).toBe(true);
});

it("counts a day's fires of the whole tree together", async () => {
	const other = await make(HELPER);
	if (!other.ok) throw new Error("not made");
	await db.query(
		`insert into chat_wake_fire(wake_id,fire,user_id,root_session_id,kind,at,due_at)
		 select $1,n,$2,$3,'time',$4::float8+n,$4 from generate_series(100,$5) n`,
		[
			other.id,
			WAKE_USER,
			WAKE_CHAT,
			start,
			99 + CHAT_WAKE_LIMITS.firesPerChatPerDay,
		],
	);
	await make(WAKE_CHAT, 5);
	expect(await claimDueWakes({ now: start + 20 * MINUTE })).toEqual([]);
});

it("lets the person cancel a helper's wake from the chat, and an agent only its own", async () => {
	const made = await make(HELPER);
	if (!made.ok) throw new Error("not made");
	const cancel = (by: { sessionId?: string; rootId?: string }) =>
		cancelWake({ userId: WAKE_USER, id: made.id, now: start, ...by });
	expect(await cancel({ sessionId: WAKE_CHAT })).toBe(false);
	expect(await cancel({ rootId: OTHER_CHAT })).toBe(false);
	expect(await cancel({ rootId: WAKE_CHAT })).toBe(true);
	expect(await helperWakes(WAKE_USER, HELPER)).toEqual([]);
});

/** The wake's message, waiting for the running turn to end. */
const queued = (wakeId: string) =>
	db.query(
		"insert into agent_peer_inbox(id,recipient_id,message,queued_send) values($1,$2,'',$3::jsonb)",
		[
			wakeId,
			HELPER,
			JSON.stringify({ item: { text: chatWakeQueueText(wakeId, 1, "x") } }),
		],
	);

it("still lists a wake that fired, so a turn that ends before reading it waits on", async () => {
	await make(HELPER);
	const [fire] = await claimDueWakes({ now: start + 10 * MINUTE });
	if (!fire) throw new Error("not due");
	await settleWake(fire, { sent: true, now: start + 10 * MINUTE });
	expect(await helperWakes(WAKE_USER, HELPER)).toEqual([]);
	await queued(fire.id);
	expect(await helperWakes(WAKE_USER, HELPER)).toMatchObject([
		{ id: fire.id, active: false, fires: 1, unread: true },
	]);
	await db.query("update agent_peer_inbox set accepted=true");
	expect(await helperWakes(WAKE_USER, HELPER)).toEqual([]);
});

it("parks a helper once its turn ended, never one whose next turn runs or that was stopped", async () => {
	expect(await parkHelper(HELPER, "Waiting for the CI run")).toBe(false);
	await parked(HELPER);
	expect(await state(HELPER)).toEqual({
		task_state: "waiting",
		task_summary: "Waiting for the CI run",
	});
	expect(await helperWaitingNow(HELPER)).toBe("Waiting for the CI run");
	expect(await helperWaitingNow(HELPERS_HELPER)).toBeNull();
	await db.query("update agent_session set task_state='idle' where id=$1", [
		HELPERS_HELPER,
	]);
	expect(await parkHelper(HELPERS_HELPER, "Waiting for x")).toBe(false);
});

it("ends what stopped helpers wait for, also a wake that fired and was not read, and leaves the chat's own", async () => {
	const made = await make(HELPER);
	if (!made.ok) throw new Error("not made");
	await make(WAKE_CHAT);
	await parked(HELPER);
	await queued(made.id);
	await endHelperWaits(WAKE_USER, [HELPER], start);
	expect((await db.query("select 1 from agent_peer_inbox")).rows).toEqual([]);
	expect(await helperWakes(WAKE_USER, HELPER)).toEqual([]);
	expect((await state(HELPER)).task_state).toBe("idle");
	expect(await activeWakes(WAKE_USER, WAKE_CHAT)).toHaveLength(1);
	expect(await claimDueWakes({ now: start + 10 * MINUTE })).toHaveLength(1);
});

it("ends the whole tree's wakes when the chat is archived, and deletes them with it", async () => {
	await make(HELPERS_HELPER);
	await parked(HELPERS_HELPER);
	await db.query("update agent_session set archived_at=now() where id=$1", [
		WAKE_CHAT,
	]);
	expect(await claimDueWakes({ now: start + 10 * MINUTE })).toEqual([]);
	expect((await state(HELPERS_HELPER)).task_state).toBe("idle");
	expect(await make(HELPERS_HELPER)).toMatchObject({ ok: false });
	await db.query("delete from agent_session where id=$1", [WAKE_CHAT]);
	expect((await db.query("select 1 from chat_wake")).rows).toEqual([]);
});

const commandItem = (extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		kind: "dynamicToolCall",
		background: {
			id: "c1",
			label: "the tests",
			startedAt: start,
			wake: true,
			...extra,
		},
	});
const record = (sessionId: string, item: string, position = 0) =>
	db.query(
		"insert into agent_session_item values($1,$2,'dynamicToolCall',$3::jsonb)",
		[sessionId, position, item],
	);

it("finds the helpers nothing wakes any more, and not those that wait for a time or a command", async () => {
	await make(HELPER);
	await parked(HELPER);
	await parked(HELPERS_HELPER);
	await record(HELPERS_HELPER, commandItem());
	const aged = () =>
		db.query("update agent_session set updated_at=now()-interval '1 minute'");
	await aged();
	expect(await strandedHelpers()).toEqual([]);
	await db.query("update chat_wake set status='cancelled'");
	await db.query("delete from agent_session_item");
	expect((await strandedHelpers()).map((helper) => helper.id).sort()).toEqual([
		HELPER,
		HELPERS_HELPER,
	]);
});

it("counts the commands a chat and its helpers asked to be woken by", async () => {
	await record(WAKE_CHAT, commandItem());
	await record(HELPERS_HELPER, commandItem({ id: "c2", exitCode: 0 }));
	await record(HELPER, commandItem({ id: "c3", wake: undefined }));
	expect(
		await commandWakesOfTree({
			userId: WAKE_USER,
			sessionId: HELPER,
			now: start + MINUTE,
			maxSeconds: 3_600,
		}),
	).toEqual({ running: 1, today: 2 });
});
