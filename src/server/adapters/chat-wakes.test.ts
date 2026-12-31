import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	CHAT_WAKE_LIMITS,
	parseWakeCreate,
	type WakeCreateInput,
	type WakeDraft,
} from "#/domain/chat-wake";
import { githubWakeEvent } from "#/domain/github-wake-event";
import {
	activeWakes,
	cancelWake,
	claimDueWakes,
	createWake,
	holdGithubEvent,
	holdWebhookCall,
	settleWake,
} from "./chat-wakes";
import {
	chatWakeDb,
	OTHER_CHAT,
	WAKE_CHAT,
	WAKE_USER,
} from "./chat-wakes-test-db";
import { pgliteDatabase } from "./crew-hub-test-db";

const held = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("./database", () => ({ database: () => held.database }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const start = Date.UTC(2026, 11, 25, 12);
let db: PGlite;
beforeEach(async () => {
	db = await chatWakeDb();
	held.database = pgliteDatabase(db);
});
afterEach(() => db.close());

function draft(input: Partial<WakeCreateInput>): WakeDraft {
	const parsed = parseWakeCreate(
		{ reason: "the tests", ...input },
		{ now: start, timezone: null },
	);
	if (!parsed.ok || parsed.kind !== "stored") throw new Error("not stored");
	return parsed.draft;
}
const make = async (
	input: Partial<WakeCreateInput>,
	extra: { chat?: string; tokenHash?: string; repositoryId?: number } = {},
) => {
	const made = await createWake({
		userId: WAKE_USER,
		sessionId: extra.chat ?? WAKE_CHAT,
		draft: draft(input),
		timezone: "UTC",
		repositoryId: extra.repositoryId ?? null,
		tokenHash: extra.tokenHash ?? null,
		now: start,
	});
	if (!made.ok) throw new Error(made.error);
	return made.id;
};
const green = (id: number, installation = 9) => {
	const event = githubWakeEvent("check_run", {
		action: "completed",
		repository: { id: 7, full_name: "acme/shop" },
		installation: { id: installation },
		check_run: { id, name: "test", conclusion: "success" },
	});
	if (!event) throw new Error("unread");
	return event;
};
const github = { github: { event: "check_run" } };

it("fires a once-only time exactly once, also when two workers look", async () => {
	const id = await make({ time: { inMinutes: 10 } });
	expect(await claimDueWakes({ now: start + 9 * MINUTE })).toEqual([]);
	const due = start + 10 * MINUTE;
	const [one, two] = await Promise.all([
		claimDueWakes({ now: due }),
		claimDueWakes({ now: due }),
	]);
	expect([...one, ...two]).toHaveLength(1);
	const [fire] = [...one, ...two];
	expect(fire).toMatchObject({
		id,
		fire: 1,
		kind: "time",
		dueAt: due,
		events: [],
	});
	await settleWake(fire, { sent: true, now: due });
	expect(await claimDueWakes({ now: due + HOUR })).toEqual([]);
	expect(await activeWakes(WAKE_USER, WAKE_CHAT)).toEqual([]);
});

it("sends the same fire again after a worker died, not a new one", async () => {
	await make(github, { repositoryId: 7 });
	await holdGithubEvent({ event: green(1), key: "a", now: start });
	const [first] = await claimDueWakes({ now: start });
	// The worker died. Another event came while the lease ran out.
	await holdGithubEvent({ event: green(2), key: "b", now: start + MINUTE });
	expect(await claimDueWakes({ now: start + MINUTE })).toEqual([]);
	const [again] = await claimDueWakes({ now: start + 10 * MINUTE });
	expect(again).toEqual(first);
	expect(again.events).toHaveLength(1);
});

it("collapses a redelivered event and tells a burst together", async () => {
	const id = await make({ ...github, repeat: true }, { repositoryId: 7 });
	expect(await holdGithubEvent({ event: green(1), key: "a", now: start })).toBe(
		1,
	);
	await holdGithubEvent({ event: green(1), key: "a", now: start });
	const [first] = await claimDueWakes({ now: start });
	expect(first.events).toHaveLength(1);
	await settleWake(first, { sent: true, now: start });
	// The redelivery of an event that was told already is nothing new.
	await holdGithubEvent({ event: green(1), key: "a", now: start + 1000 });
	await holdGithubEvent({ event: green(2), key: "b", now: start + 1000 });
	await holdGithubEvent({ event: green(3), key: "c", now: start + 2000 });
	expect(await claimDueWakes({ now: start + 3000 })).toEqual([]);
	const [second] = await claimDueWakes({ now: start + MINUTE });
	expect(second).toMatchObject({ id, fire: 2 });
	expect(second.events).toHaveLength(2);
});

it("keeps an event that came while the turn was being sent", async () => {
	await make({ ...github, repeat: true }, { repositoryId: 7 });
	await holdGithubEvent({ event: green(1), key: "a", now: start });
	const [first] = await claimDueWakes({ now: start });
	await holdGithubEvent({ event: green(2), key: "b", now: start + 10 });
	await settleWake(first, { sent: true, now: start + 20 });
	const [second] = await claimDueWakes({ now: start + 2 * MINUTE });
	expect(second.events).toHaveLength(1);
});

it("only counts events beyond what a wake holds", async () => {
	await make({ ...github, repeat: true }, { repositoryId: 7 });
	for (let n = 1; n <= CHAT_WAKE_LIMITS.heldEvents + 3; n++)
		await holdGithubEvent({ event: green(n), key: `k${n}`, now: start });
	const [fire] = await claimDueWakes({ now: start });
	expect(fire.events).toHaveLength(CHAT_WAKE_LIMITS.heldEvents);
	expect(fire.moreEvents).toBe(3);
});

it("ignores another repository, another installation and an ended wake", async () => {
	const id = await make(github, { repositoryId: 7 });
	const other = { ...green(1), repositoryId: 8 };
	expect(await holdGithubEvent({ event: other, key: "a", now: start })).toBe(0);
	expect(
		await holdGithubEvent({ event: green(1, 10), key: "a", now: start }),
	).toBe(0);
	expect(await cancelWake({ userId: "stranger", id, now: start })).toBe(false);
	expect(await cancelWake({ userId: WAKE_USER, id, now: start })).toBe(true);
	expect(await holdGithubEvent({ event: green(1), key: "a", now: start })).toBe(
		0,
	);
});

it("stops matching once the repository left the project", async () => {
	await make(github, { repositoryId: 7 });
	await db.exec("delete from project_repository");
	expect(await holdGithubEvent({ event: green(1), key: "a", now: start })).toBe(
		0,
	);
});

it("accepts a call by its token's hash until the wake ends, at a bounded rate", async () => {
	const tokenHash = "a".repeat(64);
	await make({ webhook: { source: "CI" }, repeat: true }, { tokenHash });
	const call = (key: string, now = start, hash = tokenHash) =>
		holdWebhookCall({ tokenHash: hash, key, title: "POST", body: "{}", now });
	expect(await call("a", start, "b".repeat(64))).toBe("unknown");
	expect(await call("a")).toBe("held");
	expect(await call("a")).toBe("held");
	for (let n = 0; n < CHAT_WAKE_LIMITS.webhookPerMinute; n++)
		await call(`k${n}`);
	expect(await call("late")).toBe("too-many");
	expect(await call("next", start + 2 * MINUTE)).toBe("held");
	expect(await call("dead", start + 8 * 24 * HOUR)).toBe("unknown");
});

it("tells the chat once when its event never came", async () => {
	await make({ webhook: { source: "CI" } }, { tokenHash: "a".repeat(64) });
	const end = start + CHAT_WAKE_LIMITS.eventExpiryMs;
	const [fire] = await claimDueWakes({ now: end });
	expect(fire.kind).toBe("expired");
	await settleWake(fire, { sent: true, now: end });
	expect(await claimDueWakes({ now: end + HOUR })).toEqual([]);
});

it("puts off, and does not lose, a wake over the chat's daily limit", async () => {
	const id = await make({ time: { everyMinutes: 5 } });
	await db.query(
		`insert into chat_wake_fire(wake_id,fire,user_id,root_session_id,kind,at,due_at)
		 select $1,1000+n,$2,$3,'time',$4::float8+n,0 from generate_series(1,$5::int) n`,
		[
			id,
			WAKE_USER,
			WAKE_CHAT,
			start - HOUR,
			CHAT_WAKE_LIMITS.firesPerChatPerDay,
		],
	);
	expect(await claimDueWakes({ now: start + 5 * MINUTE })).toEqual([]);
	const [view] = await activeWakes(WAKE_USER, WAKE_CHAT);
	expect(view.dueAt).toBe(start - HOUR + 1 + 24 * HOUR);
	expect(await claimDueWakes({ now: view.dueAt as number })).toHaveLength(1);
});

it("skips the times that passed while nothing ran", async () => {
	await make({ time: { everyMinutes: 10 } });
	const late = start + 65 * MINUTE;
	const [fire] = await claimDueWakes({ now: late });
	await settleWake(fire, { sent: true, now: late });
	expect(await claimDueWakes({ now: late })).toEqual([]);
	const [view] = await activeWakes(WAKE_USER, WAKE_CHAT);
	expect(view.dueAt).toBe(start + 70 * MINUTE);
});

it("tries a failed delivery again, then stops and says why", async () => {
	await make({ time: { inMinutes: 1 } });
	let now = start + MINUTE;
	for (let n = 1; n <= CHAT_WAKE_LIMITS.deliveryAttempts; n++) {
		const [fire] = await claimDueWakes({ now });
		expect(fire.fire).toBe(1);
		await settleWake(fire, { sent: false, problem: "No model.", now });
		now += HOUR;
	}
	expect(await claimDueWakes({ now })).toEqual([]);
	const [view] = await activeWakes(WAKE_USER, WAKE_CHAT);
	expect(view).toMatchObject({ status: "blocked", problem: "No model." });
});

it("limits the active wakes of a chat, counting two at once correctly", async () => {
	const all = await Promise.all(
		Array.from({ length: CHAT_WAKE_LIMITS.activePerChat + 2 }, () =>
			createWake({
				userId: WAKE_USER,
				sessionId: WAKE_CHAT,
				draft: draft({ time: { inMinutes: 5 } }),
				timezone: "UTC",
				repositoryId: null,
				tokenHash: null,
				now: start,
			}),
		),
	);
	expect(all.filter((made) => made.ok)).toHaveLength(
		CHAT_WAKE_LIMITS.activePerChat,
	);
	await make({ time: { inMinutes: 5 } }, { chat: OTHER_CHAT });
});

it("refuses a chat that is not the person's", async () => {
	const made = await createWake({
		userId: "stranger",
		sessionId: WAKE_CHAT,
		draft: draft({ time: { inMinutes: 5 } }),
		timezone: "UTC",
		repositoryId: null,
		tokenHash: null,
		now: start,
	});
	expect(made.ok).toBe(false);
});

it("ends the wakes of an archived chat, and deletes them with it", async () => {
	await make({ time: { inMinutes: 5 } });
	await db.query("update agent_session set archived_at=now() where id=$1", [
		WAKE_CHAT,
	]);
	expect(await activeWakes(WAKE_USER, WAKE_CHAT)).toEqual([]);
	expect(await claimDueWakes({ now: start + HOUR })).toEqual([]);
	await db.query("delete from agent_session where id=$1", [WAKE_CHAT]);
	expect((await db.query("select 1 from chat_wake")).rows).toEqual([]);
});

it("keeps the tables from the Data API's roles", async () => {
	for (const table of ["chat_wake", "chat_wake_event", "chat_wake_fire"]) {
		await db.exec("set role authenticated");
		await expect(db.query(`select * from ${table}`)).rejects.toThrow();
		await db.exec("reset role");
	}
});
