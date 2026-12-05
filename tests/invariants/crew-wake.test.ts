import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Y_WAKES_PER_USER_PER_DAY } from "#/domain/y-default";
import type { CrewNote } from "#/domain/y-squared-crew";
import { SqliteYSquaredCrew } from "#/server/edge/y-squared-crew-store";
import { deliverY2Wake } from "#/server/services/y-wake-delivery";
import { yWakeGate } from "#/server/services/y-wake-gate";

/**
 * CREW-04 and CREW-06 (docs/invariants/crew-and-rotation.md) on the real crew
 * store (node:sqlite standing in for the object's SQLite, as
 * src/server/edge/y-squared-crew-store.test.ts does) and the real wake gate
 * and delivery with stub adapters.
 */
function sql() {
	const db = new DatabaseSync(":memory:");
	return {
		exec(query: string, ...bindings: (string | number | null)[]) {
			const statement = db.prepare(query);
			if (/^\s*select/i.test(query)) {
				const rows = statement.all(...bindings);
				return { toArray: () => rows.map((row) => ({ ...row })) };
			}
			statement.run(...bindings);
			return { toArray: () => [] };
		},
	};
}
const note = (over: Partial<CrewNote> = {}): CrewNote => ({
	sessionId: "t1",
	title: "Fix sign-up",
	state: "working",
	waitingOn: null,
	prUrl: null,
	lastReply: null,
	userId: "u",
	projectId: "p",
	ySquaredId: "y2",
	...over,
});
const T0 = 1_000_000_000_000;

describe("CREW-04: the person's own direct message to a thread always reaches Y²", () => {
	it("control: the same sequence without Y²'s mark wakes Y²", () => {
		const crew = new SqliteYSquaredCrew(sql() as never);
		crew.noteThread(note(), T0);
		crew.noteThread(note({ state: "finished" }), T0 + 120_000);
		crew.takeWake(T0 + 120_000);
		crew.wakeSent(99);
		crew.noteThread(
			note({ lastRequest: "Use the new logo" }),
			T0 + 20 * 60_000,
		);
		expect(crew.wakeState().pending).toBe(true);
	});

	it("counterexample: Y²'s steer into a running thread leaves a mark that swallows the person's next message", () => {
		const crew = new SqliteYSquaredCrew(sql() as never);
		crew.noteThread(note(), T0); // the thread is working
		// Y² message_thread with mode steer: markSent(chat.id), then a steer (no turn start, so no note uses the mark)
		crew.noteY2Sent("t1", T0 + 1_000);
		crew.noteThread(note({ state: "finished" }), T0 + 120_000);
		crew.takeWake(T0 + 120_000); // the settle wake fires and is sent
		crew.wakeSent(99);
		// 20 minutes later the person messages the thread themselves
		crew.noteThread(
			note({ lastRequest: "Use the new logo" }),
			T0 + 20 * 60_000,
		);
		expect(crew.wakeState().pending).toBe(false);
		expect(crew.thread("t1")?.personMessage ?? null).toBeNull();
	});
});

describe("CREW-06: the per-user daily cap counts wakes Y² received", () => {
	it("counterexample: every retry of a wake whose send fails spends one of the day's wakes", async () => {
		let counted = 0;
		const gate = () =>
			yWakeGate(
				{ userId: "u", harnessId: "api", listedModelId: "conn|model" },
				{
					route: async () =>
						({ harnessId: "api", modelId: "conn|model" }) as never,
					claudePlanUsage: async () => null,
					consumeWake: async (_user, cap) => ++counted <= cap,
				},
			);
		const deliver = () =>
			deliverY2Wake(
				{
					gate,
					busy: async () => false,
					stage: async () => {},
					accepted: async () => false,
					unstage: async () => {},
					send: async () => {
						throw new Error("Turn start failed.");
					},
				},
				{
					target: { sessionId: "y2" },
					at: T0,
					body: "t1 finished",
					chat: { harness: "api", listedModelId: "conn|model" },
				},
			).catch(() => "failed");
		// runCrewAlarm retries a failed enqueue 8 times in all (30 s, 1, 2, then 5 min).
		const outcomes = [];
		for (let attempt = 0; attempt < 8; attempt++)
			outcomes.push(await deliver());
		expect(outcomes).toEqual(Array(8).fill("failed"));
		expect(counted).toBe(8);
		expect(Y_WAKES_PER_USER_PER_DAY).toBe(600);
	});
});

describe("KEY-03: a retried wake carries the same idempotency key as the attempt it retries", () => {
	it("counterexample: the retry's key is derived from the retry's own time, so a send that did land is sent again", () => {
		const crew = new SqliteYSquaredCrew(sql() as never);
		const { alarmAt } = crew.noteThread(note({ state: "finished" }), T0);
		const first = crew.takeWake(alarmAt as number);
		if (first.action !== "send") throw new Error("expected a send");
		// The send fails for the caller (it may have committed): runCrewAlarm hands the wake back.
		const { retryAt } = crew.returnWake(alarmAt as number, first.counted);
		const second = crew.takeWake(retryAt as number);
		if (second.action !== "send") throw new Error("expected a retry send");
		// y-squared-crew.ts enqueueWake keys the send wakeMessageId(`y2:${sessionId}:${at}`) with at = next.lastWakeAt.
		expect(second.next.lastWakeAt).not.toBe(first.next.lastWakeAt);
		expect(second.body).toContain("Fix sign-up");
	});
});
