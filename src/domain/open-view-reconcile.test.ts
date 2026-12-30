import { expect, it } from "vitest";
import { SessionItemId } from "./ids";
import {
	computerSaysTurnEnded,
	nextMessageStarts,
	type OpenChatView,
	reconcileOpenView,
} from "./open-view-reconcile";
import {
	itemsWithSendRegistered,
	type SessionItem,
	type SessionTurnStatus,
	sendsAfterView,
	sessionItemsQueuedWithUser,
} from "./session-item";

// A new chat's first message on this computer (2026-12-14): the page shows it
// and the working line at Enter, before the computer's store holds the chat;
// the store's view of the chat then replaces it with one copy, never none.

type View = {
	agentSessionId: string;
	items: readonly SessionItem[];
	turnStatus: SessionTurnStatus;
};
const MESSAGE = "m1";

function sentAtEnter(now: number) {
	const items = sessionItemsQueuedWithUser(
		[],
		"Write the release notes",
		MESSAGE,
	);
	const shown: View = { agentSessionId: "chat", items, turnStatus: "running" };
	const { sends } = itemsWithSendRegistered([], items, MESSAGE, now);
	return { shown, sends };
}

it("shows the person's message and a running turn at Enter, before any store or server view", () => {
	const { shown } = sentAtEnter(1_000);
	expect(shown.turnStatus).toBe("running");
	expect(
		shown.items.filter((item) => item.kind === "userMessage"),
	).toHaveLength(1);
});

it("keeps the message through a view read before the store held it, and shows it once when the store's view holds it", () => {
	const now = 1_000;
	const { shown, sends } = sentAtEnter(now);
	// Read before the runner wrote the message: the chat, running, with nothing in it yet.
	const early = reconcileOpenView({
		current: shown,
		received: { agentSessionId: "chat", items: [], turnStatus: "running" },
		progressFresh: false,
		stopRequested: false,
		sends,
		now: now + 50,
	});
	const afterEarly = early ?? shown;
	expect(afterEarly.items.map((item) => item.id)).toEqual([MESSAGE]);
	// The store's view holds the message (its own copy, same id) and the start of the reply.
	const stored: View = {
		agentSessionId: "chat",
		turnStatus: "running",
		items: [
			{
				kind: "userMessage",
				id: SessionItemId(MESSAGE),
				text: "Write the release notes",
			},
			{ kind: "agentMessage", id: SessionItemId("a1"), text: "Echo" },
		],
	};
	const replaced = reconcileOpenView({
		current: afterEarly,
		received: stored,
		progressFresh: false,
		stopRequested: false,
		sends,
		now: now + 120,
	});
	expect(replaced?.items.map((item) => item.id)).toEqual([MESSAGE, "a1"]);
	// The record is confirmed by that view, so a stale view later cannot bring a second copy.
	const confirmed = sendsAfterView(sends, stored.items, now + 120);
	expect(confirmed[0]?.confirmedAt).toBe(now + 120);
});

// CI, 2026-12-22: Stop was gone while a send waited for its answer.
const user = (id: string, queued = false): SessionItem => ({
	kind: "userMessage",
	id: SessionItemId(id),
	text: id,
	...(queued ? { queued: true as const } : {}),
});
const reply = (id: string): SessionItem => ({
	kind: "agentMessage",
	id: SessionItemId(id),
	text: id,
});
const now = 100_000;
const send = (id: string, confirmedAt?: number) => ({
	id,
	text: id,
	sentAt: now - 5_000,
	...(confirmedAt ? { confirmedAt } : {}),
});
const before = [user("ask"), reply("answer")];
const waiting: View = {
	agentSessionId: "chat",
	items: [...before, user("first"), user("second", true)],
	turnStatus: "running",
};
const unanswered = [send("first"), send("second")];

for (const turnStatus of ["idle", "completed", "failed"] as const) {
	const read = (
		items: readonly SessionItem[],
		sends = unanswered,
		stopRequested = false,
		current = waiting,
	) =>
		reconcileOpenView({
			current,
			received: { agentSessionId: "chat", items, turnStatus },
			progressFresh: false,
			stopRequested,
			sends,
			now,
		});

	it(`a view without the unanswered message does not end its turn (${turnStatus})`, () => {
		const shown = read(before) ?? waiting;
		expect(shown.turnStatus).toBe("running");
		expect(shown.items.map((item) => item.id)).toEqual(
			waiting.items.map((item) => item.id),
		);
	});

	it(`a view that holds the message with its turn ended ends it (${turnStatus})`, () => {
		const ended = read(
			[...before, user("first"), reply("done")],
			[send("first")],
			false,
			{ ...waiting, items: [...before, user("first")] },
		);
		expect(ended?.turnStatus).toBe(turnStatus);
	});

	it(`this computer's store ends the turn only when it holds the message (${turnStatus})`, () => {
		const says = (
			items: readonly SessionItem[],
			sends: ReturnType<typeof send>[],
			current = waiting,
		) =>
			computerSaysTurnEnded({
				current,
				store: { items, turnStatus },
				sends,
				now,
			});
		expect(says(before, unanswered), "neither message").toBe(false);
		expect(
			says(before, [send("first", now), send("second", now)]),
			"the server has it, this computer not yet",
		).toBe(false);
		expect(
			says([...before, user("first")], [send("first", now), send("second")]),
			"the next one is unanswered",
		).toBe(false);
		// A crash: the store holds the message; one waiting behind it does not count.
		expect(
			says(
				[...before, user("first")],
				[send("first", now), send("second", now)],
			),
			"a crashed turn",
		).toBe(true);
		expect(says([...before, user("first")], []), "sent long ago").toBe(true);
	});
}

// Mac run, 2026-12-23: a running chat showed done for 50 ms just after it was
// opened. The page had seen its message in this computer's store; then one read
// was answered by the server, whose record of the chat is empty and idle. The
// message was put back into that view, which then passed as holding it.
for (const turnStatus of ["idle", "completed", "failed"] as const)
	for (const [what, held] of [
		["an empty view", []],
		["the turn before", before],
	] as const)
		it(`a view that lacks a message already seen in one does not end its turn (${turnStatus}, ${what})`, () => {
			const current: View = {
				...waiting,
				items: [...before, user("first"), reply("so far")],
			};
			// In the page's order: the store's view confirms the send, then the server's lands.
			const sends = sendsAfterView([send("first")], current.items, now);
			expect(sends[0]?.confirmedAt).toBe(now);
			for (const later of [now + 60, now + 20_000, now + 60_000]) {
				const shown =
					reconcileOpenView({
						current,
						received: { agentSessionId: "chat", items: held, turnStatus },
						progressFresh: false,
						stopRequested: false,
						sends,
						now: later,
					}) ?? current;
				expect(shown.turnStatus, `${later - now} ms later`).toBe("running");
				expect(shown.items.map((item) => item.id)).toEqual(
					current.items.map((item) => item.id),
				);
			}
		});

it("a pressed Stop still ends a turn whose message the view lacks", () => {
	const stopped = reconcileOpenView({
		current: waiting,
		received: { agentSessionId: "chat", items: before, turnStatus: "idle" },
		progressFresh: false,
		stopRequested: true,
		sends: unanswered,
		now,
	});
	expect(stopped?.turnStatus).toBe("idle");
});

it("a failed send no longer holds the turn: its message left the page", () => {
	const ended = reconcileOpenView({
		current: { ...waiting, items: before },
		received: {
			agentSessionId: "chat",
			items: before,
			turnStatus: "completed",
		},
		progressFresh: false,
		stopRequested: false,
		sends: unanswered,
		now,
	});
	// The guard for the last message shown decides, as before this rule.
	expect(ended?.turnStatus).toBe("completed");
});

it("a store still running the turn says nothing", () => {
	expect(
		computerSaysTurnEnded({
			current: waiting,
			store: { items: waiting.items, turnStatus: "running" },
			sends: [],
		}),
	).toBe(false);
});

// Mac CI, 2026-12-22: a new chat in a project of this computer is not on the
// server, which answers a read of it with an empty view that names no chat.
const accountOnly = {
	agentSessionId: null,
	items: [] as readonly SessionItem[],
	turnStatus: "idle" as const,
};

it("a view that names no chat leaves the new empty chat open", () => {
	const kept = reconcileOpenView<OpenChatView>({
		current: { agentSessionId: "new-chat", items: [], turnStatus: "idle" },
		received: accountOnly,
		progressFresh: false,
		stopRequested: false,
	});
	expect(kept?.agentSessionId).toBe("new-chat");
});

// Linux CI, run 51697074870: a read of a computer's chat failed for a moment
// and the server, which has no record of it, answered with that empty view. The
// open chat became a new one, and what was typed then was gone when it came back.
it("a view that names no chat never takes an open chat's messages away", () => {
	const kept = reconcileOpenView<OpenChatView>({
		current: {
			agentSessionId: "chat",
			turnStatus: "completed",
			items: [
				{ kind: "userMessage", id: SessionItemId(MESSAGE), text: "Hello" },
			],
		},
		received: accountOnly,
		progressFresh: false,
		stopRequested: false,
	});
	expect(kept).toBeNull();
});

it("a view that names no chat is taken as it is when none is open", () => {
	const taken = reconcileOpenView<OpenChatView>({
		current: { agentSessionId: null, items: [], turnStatus: "idle" },
		received: accountOnly,
		progressFresh: false,
		stopRequested: false,
	});
	expect(taken).toEqual(accountOnly);
});

// A turn on its second tool: the page shows the running tool from the live
// progress, the computer's store does not hold it yet. Its view was refused as
// an old one, and with it the queue's copy of a message sent meanwhile: no
// Send, Edit or Remove for as long as the tool ran.
it("gives a waiting message its buttons from a view that lacks the running tool, and changes nothing else", () => {
	const tool = (id: string): SessionItem => ({
		kind: "agentMessage",
		id: SessionItemId(id),
		text: id,
	});
	const waiting: SessionItem = {
		kind: "userMessage",
		id: SessionItemId(MESSAGE),
		text: "And then this",
		queued: true,
		onComputer: true,
		changeable: false,
	};
	const current: View = {
		agentSessionId: "chat",
		turnStatus: "running",
		items: [tool("t1"), tool("t2"), waiting],
	};
	const read = (items: readonly SessionItem[]) =>
		reconcileOpenView({
			current,
			received: { ...current, items },
			progressFresh: false,
			stopRequested: false,
			sends: [],
		});
	const held = { ...waiting, changeable: true };
	expect(read([tool("t1"), held])?.items).toEqual([
		tool("t1"),
		tool("t2"),
		held,
	]);
	// Nothing to take from it: still an old view.
	expect(read([tool("t1")])).toBeNull();
	// One the page no longer shows waiting is not brought back.
	expect(
		reconcileOpenView({
			current: { ...current, items: [tool("t1"), tool("t2")] },
			received: { ...current, items: [tool("t1"), held] },
			progressFresh: false,
			stopRequested: false,
			sends: [],
		}),
	).toBeNull();
});

// The rule of computer-turns.ts. The forced run of 2026-12-23: the view held
// when the chat was opened was still empty, so no message told an older view
// from a newer one; only this computer's store said the turn ran.
for (const turnStatus of ["idle", "completed", "failed"] as const)
	for (const [what, shown] of [
		["nothing", []],
		["the turn before", before],
		["the message", waiting.items],
	] as const)
		for (const [named, agentSessionId] of [
			["names the chat", "chat"],
			["names no chat", null],
		] as const)
			it(`a turn this computer runs is not ended by a view from elsewhere (${turnStatus}, shows ${what}, ${named})`, () => {
				const land = (rule: {
					computerTurnRuns?: boolean;
					stopRequested?: boolean;
				}) => {
					const current: OpenChatView = {
						agentSessionId: "chat",
						items: shown,
						turnStatus: "running",
					};
					return (
						reconcileOpenView<OpenChatView>({
							current,
							received: { agentSessionId, items: shown, turnStatus },
							progressFresh: false,
							stopRequested: false,
							sends: [],
							now,
							...rule,
						}) ?? current
					).turnStatus;
				};
				expect(land({ computerTurnRuns: true })).toBe("running");
				// Not stuck: the store no longer says so, or Stop was pressed.
				if (shown.length === 0) expect(land({})).toBe(turnStatus);
				if (shown.length === 0 || turnStatus === "idle")
					expect(land({ computerTurnRuns: true, stopRequested: true })).toBe(
						land({ stopRequested: true }),
					);
			});

// A person on the web removed a waiting message while a read of the chat was
// under way (2026-12-24): the read, from before the Remove, put the message
// back, and as no later view held it, none that ended the turn was taken: the
// answers never showed until a reload.
{
	const user = (id: string, queued = false) =>
		({
			kind: "userMessage",
			id: SessionItemId(id),
			text: id,
			...(queued ? { queued: true, changeable: true, onComputer: true } : {}),
		}) as SessionItem;
	const answer = (id: string) =>
		({
			kind: "agentMessage",
			id: SessionItemId(id),
			text: id,
			status: "completed",
		}) as unknown as SessionItem;
	const view = (
		turnStatus: SessionTurnStatus,
		...items: SessionItem[]
	): View => ({ agentSessionId: "chat", items, turnStatus });
	const ids = (shown: View) => shown.items.map((item) => item.id);
	const settled = view(
		"completed",
		user("long"),
		answer("long-answer"),
		user("edited"),
		answer("edited-answer"),
	);
	const NOW = 1_000_000;
	const sent = (id: string, ago: number) => ({
		id,
		text: id,
		sentAt: NOW - ago,
		confirmedAt: NOW - ago + 100,
	});
	const take = (
		current: View,
		received: View,
		more: Partial<Parameters<typeof reconcileOpenView<View>>[0]> = {},
	) =>
		reconcileOpenView({
			current,
			received,
			progressFresh: false,
			stopRequested: false,
			now: NOW,
			...more,
		}) ?? current;

	it("a removed waiting message is not put back by a read from before the Remove, and the answers after it show", () => {
		const removed = new Set(["unwanted"]);
		const sends = [sent("long", 900), sent("edited", 600)];
		let shown = view("running", user("long"), user("edited", true));
		shown = take(
			shown,
			view(
				"running",
				user("long"),
				user("edited", true),
				user("unwanted", true),
			),
			{ sends, removed },
		);
		expect(ids(shown)).toEqual(["long", "edited"]);
		shown = take(shown, settled, { sends, removed });
		expect(ids(shown)).toEqual(ids(settled));
		expect(shown.turnStatus).toBe("completed");
	});

	it("a message sent now is not offered again by a read from before the press; others keep their Send", () => {
		const released = new Set(["pressed"]);
		const before = view(
			"running",
			user("long"),
			user("pressed", true),
			user("next", true),
		);
		const marks = (shown: View) =>
			shown.items.map((item) =>
				item.kind === "userMessage" ? Boolean(item.released) : null,
			);
		const shown = take(before, before, { released });
		expect(ids(shown)).toEqual(["long", "pressed", "next"]);
		expect(marks(shown)).toEqual([false, true, false]);
		const read = view("running", user("long"), user("pressed"));
		expect(marks(take(shown, read, { released }))).toEqual([false, false]);
	});

	it("a removed message a turn took first shows as sent", () => {
		const shown = take(
			view("running", user("long")),
			view("running", user("long"), answer("a"), user("unwanted")),
			{ removed: new Set(["unwanted"]) },
		);
		expect(ids(shown)).toEqual(["long", "a", "unwanted"]);
	});

	it("a waiting message removed on another device does not keep the turn's end off the page", () => {
		const shown = view(
			"running",
			user("long"),
			user("edited", true),
			user("unwanted", true),
		);
		expect(ids(take(shown, settled))).toEqual(ids(settled));
		// The page's own send: held for a while against older views, then let go.
		const sends = [sent("unwanted", 40_000)];
		expect(ids(take(shown, settled, { sends }))).toEqual(ids(settled));
	});

	it("a settled view from before a waiting message just sent still does not end the turn", () => {
		const shown = view("running", user("long"), user("new", true));
		const older = view("completed", user("before"), answer("before-answer"));
		expect(take(shown, older)).toBe(shown);
		const sends = [{ id: "new", text: "new", sentAt: NOW - 100 }];
		expect(
			take(shown, view("completed", user("long"), answer("a")), { sends }),
		).toBe(shown);
	});
}

// A message sent as the answer before it finished (2026-12-30): the live update
// that ended that answer held the message too, so the chat looked idle for up
// to 11 s: no "Working on it", no Stop.
it("a finished answer does not end the turn of the message sent behind it", () => {
	const user = (id: string, queued?: true): SessionItem => ({
		kind: "userMessage",
		id: SessionItemId(id),
		text: id,
		...(queued ? { queued } : {}),
	});
	const answer = (id: string): SessionItem => ({
		kind: "agentMessage",
		id: SessionItemId(id),
		text: id,
	});
	const before = [user("u1"), answer("a1")];
	const base = {
		shown: "running" as const,
		said: "completed" as const,
		stopRequested: false,
		sends: [],
		now: 1_000,
	};
	// Waiting as the page shows it, already taken by a turn in the update.
	expect(
		nextMessageStarts({
			...base,
			current: [...before, user("u2", true)],
			next: [...before, user("u2")],
		}),
	).toBe(true);
	// Sent a moment ago on this page, never marked waiting.
	expect(
		nextMessageStarts({
			...base,
			current: [...before, user("u2")],
			next: [...before, user("u2")],
			sends: [{ id: "u2", text: "u2", sentAt: 900 }],
		}),
	).toBe(true);
	const waiting = {
		...base,
		current: [...before, user("u2", true)],
		next: [...before, user("u2", true)],
	};
	expect(nextMessageStarts(waiting)).toBe(true);
	// Stopped, failed, answered, or a turn that ended without words: it is over.
	expect(nextMessageStarts({ ...waiting, stopRequested: true })).toBe(false);
	expect(nextMessageStarts({ ...waiting, said: "failed" })).toBe(false);
	expect(
		nextMessageStarts({ ...waiting, next: [...waiting.next, answer("a2")] }),
	).toBe(false);
	expect(
		nextMessageStarts({ ...base, current: [user("u1")], next: [user("u1")] }),
	).toBe(false);
});
