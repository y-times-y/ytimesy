import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { crewHubDb, pgliteDatabase } from "./crew-hub-test-db";

// The user's hub without a Durable Object, on the real migration: turn status
// per chat, change signals (both with the seq they changed at), and the
// month's usage.

const world = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("./database", () => ({ database: () => world.database }));

import {
	addUserUsage,
	noteHubSignals,
	noteHubTurn,
	readHub,
	readHubSeq,
	userUsage,
} from "./user-hub-store";

let db: PGlite;
beforeAll(async () => {
	db = await crewHubDb();
}, 60_000);
let n = 0;
let user: string;
beforeEach(() => {
	world.database = pgliteDatabase(db);
	user = `user-${++n}`;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());
const T0 = Date.UTC(2026, 10, 30, 12);

it("a turn's status is read whole on connect, then only what changed", async () => {
	expect(await readHubSeq(user)).toBe(0);
	await noteHubTurn(user, { sessionId: "a", turnStatus: "running", at: T0 });
	await noteHubTurn(user, {
		sessionId: "b",
		turnStatus: "running",
		at: T0 + 1,
	});
	const whole = await readHub(user);
	expect(whole.chats).toEqual({
		a: { turnStatus: "running" },
		b: { turnStatus: "running" },
	});
	expect(whole.seq).toBe(2);
	await noteHubTurn(user, {
		sessionId: "a",
		turnStatus: "completed",
		at: T0 + 5,
	});
	const change = await readHub(user, whole.seq);
	expect(change.chats).toEqual({ a: { turnStatus: "completed" } });
	expect(change.seq).toBe(3);
	// Nothing newer: an empty read at the same version.
	expect((await readHub(user, change.seq)).chats).toEqual({});
});

it("drops an older change and does not spend a version on an unchanged status", async () => {
	await noteHubTurn(user, {
		sessionId: "a",
		turnStatus: "running",
		at: T0 + 10,
	});
	expect(
		await noteHubTurn(user, { sessionId: "a", turnStatus: "idle", at: T0 + 5 }),
	).toBe(false);
	expect((await readHub(user)).chats.a).toEqual({ turnStatus: "running" });
	// The same status again, later: stored, but nothing to push.
	expect(
		await noteHubTurn(user, {
			sessionId: "a",
			turnStatus: "running",
			at: T0 + 20,
		}),
	).toBe(false);
	expect(await readHubSeq(user)).toBe(1);
});

it("signals carry a stamp that only grows, and two changes in one millisecond differ", async () => {
	await noteHubSignals(user, ["sessions:p1", "projects"]);
	const first = await readHub(user);
	expect(Object.keys(first.signals).sort()).toEqual([
		"projects",
		"sessions:p1",
	]);
	await noteHubSignals(user, ["projects"]);
	const second = await readHub(user, first.seq);
	expect(Object.keys(second.signals)).toEqual(["projects"]);
	expect(second.signals.projects).toBeGreaterThan(first.signals.projects);
	// A note naming nothing valid pushes nothing.
	expect(await noteHubSignals(user, ["Not A Topic!"])).toBe(false);
	expect(await readHubSeq(user)).toBe(second.seq);
});

it("concurrent writers never share or skip a version", async () => {
	await Promise.all(
		Array.from({ length: 8 }, (_, index) =>
			index % 2
				? noteHubTurn(user, {
						sessionId: `c${index}`,
						turnStatus: "running",
						at: T0 + index,
					})
				: noteHubSignals(user, [`commands:c${index}`]),
		),
	);
	expect(await readHubSeq(user)).toBe(8);
	const seqs = [
		...(
			await db.query<{ seq: number }>(
				"select seq from user_hub_chat where user_id=$1",
				[user],
			)
		).rows,
		...(
			await db.query<{ seq: number }>(
				"select seq from user_hub_signal where user_id=$1",
				[user],
			)
		).rows,
	]
		.map((row) => row.seq)
		.sort((a, b) => a - b);
	expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

it("keeps this month's usage and rolls it up", async () => {
	expect((await userUsage(user)).usage).toEqual({
		wallMs: 0,
		requests: 0,
		wsMsgs: 0,
		alarms: 0,
	});
	await addUserUsage(user, {
		wallMs: 1_000,
		requests: 2,
		wsMsgs: 3,
		alarms: 1,
	});
	const after = await addUserUsage(user, {
		wallMs: 500.4,
		requests: 1,
		wsMsgs: Number.NaN,
		alarms: -4,
	});
	expect(after.usage).toEqual({
		wallMs: 1_500,
		requests: 3,
		wsMsgs: 3,
		alarms: 1,
	});
	expect(after.period).toBe("2026-11");
	expect(after.state).toBe("ok");
	// Another user's month is separate.
	expect((await userUsage(`${user}-other`)).usage.wallMs).toBe(0);
});

it("forgets usage older than last month", async () => {
	await db.query(
		"insert into user_usage_month(user_id,period,wall_ms) values($1,'2026-08',5)",
		[user],
	);
	await addUserUsage(user, { wallMs: 1, requests: 0, wsMsgs: 0, alarms: 0 });
	const rows = await db.query(
		"select period from user_usage_month where user_id=$1",
		[user],
	);
	expect(rows.rows).toEqual([{ period: "2026-11" }]);
});

it("tells listeners whose hub changed, in the commit of the change (so an open tab reads at once, not at its next poll)", async () => {
	const heard: string[] = [];
	const stop = await db.listen("ytimesy_user_hub", (payload) => {
		heard.push(payload);
	});
	await noteHubTurn(user, { sessionId: "a", turnStatus: "running", at: T0 });
	await vi.waitFor(() => expect(heard).toEqual([user]));
	// An older change than the stored one changes nothing and tells no one.
	await noteHubTurn(user, { sessionId: "a", turnStatus: "idle", at: T0 - 5 });
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(heard).toEqual([user]);
	await stop();
});
