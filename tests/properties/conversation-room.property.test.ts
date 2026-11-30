// Model-based property tests for the chat's coordination lock (ConversationRoom):
// one owner at a time, a dead owner is always replaced, a stopped turn always
// settles, and a retired lease never comes back while another owner may exist.
//
// Fix commits: 2dc0090c (a turn is never refused its chat's lock for its
// predecessor: the room retires a lease, not the turn), cf062e49 (hand-off
// from a box does not retire the turn), d183cba9 (a lapsed owner resumes its
// lease, but not after a Stop or while another lease is live), c64bf26e and
// the 2026-11-24 incident (a stale holder is always replaced by takeover,
// except a live code restore or a stopped turn), 7f0879dd/d8ee9f38 (renewals
// are retried inside the lease).
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	RETIRED_TURN_MS,
	TURN_COORDINATION_LEASE_MS,
} from "../../src/domain/conversation-turn-control";
import { ConversationRoom } from "../../src/realtime/worker";
import { durableObjectState } from "../support/durable-object-state";
import { propertyOptions, slowPropertyOptions } from "./support";

const SESSION = "00000000-0000-4000-8000-000000000001";
const turnIds = [
	"00000000-0000-4000-8000-0000000000a1",
	"00000000-0000-4000-8000-0000000000a2",
];
const leaseIds = [
	"00000000-0000-4000-8000-0000000000b1",
	"00000000-0000-4000-8000-0000000000b2",
	"00000000-0000-4000-8000-0000000000b3",
	// Never used by the random histories: a lease nothing has retired or held.
	"00000000-0000-4000-8000-0000000000b9",
];
const FRESH_LEASE = 3;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(1_800_000_000_000);
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const stores = new WeakMap<
	ConversationRoom,
	{ get<T>(key: string): Promise<T | undefined> }
>();
function newRoom() {
	const state = durableObjectState();
	const room = new ConversationRoom(state.ctx as never, async () => {});
	stores.set(room, state.ctx.storage as never);
	return room;
}
/** What the room stores as its active turn, whichever lease. */
const activeTurn = (room: ConversationRoom) =>
	stores.get(room)?.get<{
		turnId: string;
		leaseId: string;
		expiresAt: number;
		cancelled: boolean;
		hold?: string;
	}>("active-turn");

type Action =
	| "acquire"
	| "renew"
	| "release"
	| "handoff"
	| "resume"
	| "takeover"
	| "cancel";
type Who = { turn: number; lease: number; hold?: "restore" };
type Command =
	| ({ kind: "act"; action: Action } & Who)
	| { kind: "advance"; ms: number };

async function act(room: ConversationRoom, action: Action, who: Who) {
	const response = await room.fetch(
		new Request(`https://chat.internal/turn/${action}`, {
			method: "POST",
			body: JSON.stringify({
				userId: "u",
				sessionId: SESSION,
				turnId: turnIds[who.turn],
				leaseId: leaseIds[who.lease],
				...(who.hold ? { hold: who.hold } : {}),
			}),
		}),
	);
	return response.status;
}

const who: fc.Arbitrary<Who> = fc.record({
	turn: fc.integer({ min: 0, max: 1 }),
	lease: fc.integer({ min: 0, max: 2 }),
});
const actions: Action[] = [
	"acquire",
	"renew",
	"release",
	"handoff",
	"resume",
	"takeover",
	"cancel",
];
const command: fc.Arbitrary<Command> = fc.oneof(
	{
		weight: 6,
		arbitrary: fc.record({
			kind: fc.constant("act" as const),
			action: fc.constantFrom(...actions),
			turn: fc.integer({ min: 0, max: 1 }),
			lease: fc.integer({ min: 0, max: 2 }),
		}),
	},
	{
		weight: 2,
		arbitrary: fc.record({
			kind: fc.constant("advance" as const),
			ms: fc.constantFrom(1_000, 60_000, 100_000, 200_000),
		}),
	},
);

async function play(
	room: ConversationRoom,
	commands: readonly Command[],
	checkAcquire = false,
) {
	for (const c of commands) {
		if (c.kind === "advance") {
			vi.setSystemTime(Date.now() + c.ms);
			continue;
		}
		const before = await activeTurn(room);
		const status = await act(room, c.action, c);
		// One owner at a time: an acquire only succeeds on a free lock, a lapsed
		// holder, or the very lease that already holds it.
		if (checkAcquire && c.action === "acquire" && status === 204 && before) {
			const same =
				before.turnId === turnIds[c.turn] &&
				before.leaseId === leaseIds[c.lease];
			expect(same ? !before.cancelled : before.expiresAt <= Date.now()).toBe(
				true,
			);
		}
	}
}

/** The leases that can renew right now. Renewing extends the lease, which does not change who owns it. */
async function renewers(room: ConversationRoom) {
	const owners: Who[] = [];
	for (let turn = 0; turn < turnIds.length; turn++)
		for (let lease = 0; lease < leaseIds.length; lease++)
			if ((await act(room, "renew", { turn, lease })) === 204)
				owners.push({ turn, lease });
	return owners;
}

describe("one owner at a time (2dc0090c, d183cba9)", () => {
	it("after any history at most one lease can renew, and it is the one the room holds, live and not stopped", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(command, { maxLength: 22 }),
				async (commands) => {
					const room = newRoom();
					await play(room, commands, true);
					const owners = await renewers(room);
					expect(owners.length).toBeLessThanOrEqual(1);
					for (const owner of owners) {
						const held = await room.heldTurn({
							turnId: turnIds[owner.turn] as string,
							leaseId: leaseIds[owner.lease] as string,
						});
						expect(held).not.toBeNull();
						expect(held?.cancelled).toBe(false);
						expect(held?.expiresAt).toBeGreaterThan(Date.now());
					}
				},
			),
			slowPropertyOptions({ numRuns: 150 }),
		);
	});
});

describe("a dead owner is always replaced (c64bf26e, 2026-11-24 incident)", () => {
	it("whatever the history, a takeover by the next owner succeeds unless a live restore holds the lock or that turn was stopped, and the old owner is then refused", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(command, { maxLength: 18 }),
				who,
				async (commands, next) => {
					const room = newRoom();
					await play(room, commands);
					const current = await activeTurn(room);
					const status = await act(room, "takeover", next);
					const owners = await renewers(room);
					if (status === 204) {
						// The new owner is the only one; everybody else is refused.
						expect(owners).toEqual([next]);
					} else {
						// Refused only because that very turn was stopped (no code
						// restore is generated here): the lock is left as it was.
						expect(status).toBe(409);
						expect(current?.turnId).toBe(turnIds[next.turn]);
						expect(current?.cancelled).toBe(true);
						expect(owners).toEqual([]);
					}
				},
			),
			slowPropertyOptions({ numRuns: 150 }),
		);
	});

	it("a lock whose lease lapsed never blocks another turn's acquire", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(command, { maxLength: 12 }),
				async (commands) => {
					const room = newRoom();
					await play(room, commands);
					// Everything lapses; the retirement window of a released lease passes too.
					vi.setSystemTime(
						Date.now() + TURN_COORDINATION_LEASE_MS + RETIRED_TURN_MS + 1_000,
					);
					expect(await renewers(room)).toEqual([]);
					// A fresh lease of any turn can take the lock: nothing stale holds it.
					expect(
						await act(room, "acquire", { turn: 1, lease: FRESH_LEASE }),
					).toBe(204);
				},
			),
			slowPropertyOptions({ numRuns: 100 }),
		);
	});

	it("a live code restore is never displaced by another turn's takeover", async () => {
		fc.assert(
			fc.property(fc.constant(0), () => true),
			propertyOptions({ numRuns: 1 }),
		);
		const room = newRoom();
		expect(
			await act(room, "acquire", { turn: 0, lease: 0, hold: "restore" }),
		).toBe(204);
		expect(await act(room, "takeover", { turn: 1, lease: 1 })).toBe(409);
		vi.setSystemTime(Date.now() + TURN_COORDINATION_LEASE_MS + 1);
		expect(await act(room, "takeover", { turn: 1, lease: 1 })).toBe(204);
	});
});

describe("a stopped turn always settles (c0634b37, d183cba9)", () => {
	it("after a Stop the turn cannot renew, resume or take over, but can always release; then the lock is free for the next turn", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(command, { maxLength: 10 }),
				who,
				async (commands, stopped) => {
					const room = newRoom();
					await play(room, commands);
					// The turn holds the lock and is stopped.
					// (A turn the history already stopped cannot take over: that is the rule.)
					fc.pre((await act(room, "takeover", stopped)) === 204);
					expect(await act(room, "cancel", stopped)).toBe(204);
					expect(await act(room, "renew", stopped)).toBe(409);
					expect(await act(room, "resume", stopped)).toBe(409);
					expect(await act(room, "takeover", stopped)).toBe(409);
					expect(await act(room, "release", stopped)).toBe(204);
					expect(await renewers(room)).toEqual([]);
					const other = { turn: 1 - stopped.turn, lease: FRESH_LEASE };
					expect(await act(room, "acquire", other)).toBe(204);
				},
			),
			slowPropertyOptions({ numRuns: 100 }),
		);
	});
});

describe("retirement names the lease, not the turn (2dc0090c, cf062e49)", () => {
	it("a released lease cannot come back inside the window, but the same turn under a new lease can acquire at once", async () => {
		await fc.assert(
			fc.asyncProperty(
				who,
				fc.integer({ min: 0, max: 2 }),
				async (first, offset) => {
					fc.pre(offset > 0);
					const room = newRoom();
					const second = {
						turn: first.turn,
						lease: (first.lease + offset) % 3,
					};
					expect(await act(room, "acquire", first)).toBe(204);
					expect(await act(room, "release", first)).toBe(204);
					expect(await act(room, "acquire", first)).toBe(409);
					expect(await act(room, "acquire", second)).toBe(204);
					vi.setSystemTime(Date.now() + RETIRED_TURN_MS + 1);
					await act(room, "release", second);
					expect(await act(room, "acquire", first)).toBe(204);
				},
			),
			propertyOptions({ numRuns: 30 }),
		);
	});

	it("a hand-off never retires: the same turn acquires again under any other lease at once", async () => {
		await fc.assert(
			fc.asyncProperty(
				who,
				fc.integer({ min: 1, max: 2 }),
				async (first, offset) => {
					const room = newRoom();
					const second = {
						turn: first.turn,
						lease: (first.lease + offset) % 3,
					};
					expect(await act(room, "acquire", first)).toBe(204);
					expect(await act(room, "handoff", first)).toBe(204);
					// The room forgot the turn without retiring any lease of it.
					expect(await act(room, "acquire", first)).toBe(204);
					expect(await act(room, "handoff", first)).toBe(204);
					expect(await act(room, "acquire", second)).toBe(204);
					expect(await renewers(room)).toEqual([second]);
				},
			),
			propertyOptions({ numRuns: 30 }),
		);
	});
});

describe("a lapsed owner resumes only when nothing else holds the lock (d183cba9)", () => {
	it("resume succeeds for a lapsed, unstopped lease of the same turn, and fails while another live lease holds the room", async () => {
		await fc.assert(
			fc.asyncProperty(who, async (owner) => {
				const room = newRoom();
				expect(await act(room, "acquire", owner)).toBe(204);
				vi.setSystemTime(Date.now() + TURN_COORDINATION_LEASE_MS + 1);
				expect(await act(room, "renew", owner)).toBe(409);
				expect(await act(room, "resume", owner)).toBe(204);
				expect(await act(room, "renew", owner)).toBe(204);
				// Another live lease now: the lapsed one cannot resume over it.
				const other = { turn: 1 - owner.turn, lease: owner.lease };
				expect(await act(room, "takeover", other)).toBe(204);
				expect(await act(room, "resume", owner)).toBe(409);
			}),
			propertyOptions({ numRuns: 30 }),
		);
	});
});
