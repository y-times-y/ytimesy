import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionItemId } from "./ids";
import { reconcileOpenView } from "./open-view-reconcile";
import {
	createSendConfirmer,
	SEND_CHECK_FIRST_MS,
	sendReadDelayMs,
} from "./send-confirmer";
import {
	itemsWithSendRegistered,
	SEND_NOT_ANSWERED_AFTER_MS,
	type SendRecord,
	type SessionItem,
	type SessionTurnStatus,
	sendsAfterView,
	sessionItemsQueuedWithUser,
} from "./session-item";

/**
 * A send with a DEAD socket: no hub message, no stream snapshot ever reaches
 * the page. The only way the message can be confirmed is the page reading the
 * chat over HTTP, which the send itself schedules (2 s, then 1, 2, 4, 8, 15 s
 * apart) until a view holds the message's client id.
 */
type View = {
	agentSessionId: string;
	items: readonly SessionItem[];
	hasOlderItems: boolean;
	turnStatus: SessionTurnStatus;
};

const base: SessionItem = {
	kind: "agentMessage",
	id: SessionItemId("a0"),
	text: "earlier",
};

class DeadSocketPage {
	view: View = {
		agentSessionId: "chat",
		items: [base],
		hasOlderItems: false,
		turnStatus: "idle",
	};
	sends: SendRecord[] = [];
	/** What the server has stored, by the time it stored it. */
	stored: { id: string; text: string; at: number }[] = [];
	wakeRunning = false;
	reads: number[] = [];
	confirmer = createSendConfirmer({
		reread: () => this.reread(),
		unconfirmed: (id) =>
			this.sends.some(
				(send) => send.id === id && send.confirmedAt === undefined,
			),
		now: () => Date.now(),
	});

	send(id: string, text: string) {
		const items = sessionItemsQueuedWithUser(this.view.items, text, id);
		const registered = itemsWithSendRegistered(
			this.sends,
			items,
			id,
			Date.now(),
		);
		this.sends = registered.sends;
		this.view = {
			...this.view,
			turnStatus: "running",
			items: registered.items,
		};
		this.confirmer.watch(id);
	}

	/** The server stores the message some time after the send. */
	commit(id: string, text: string) {
		this.stored.push({ id, text, at: Date.now() });
	}

	/** An HTTP read of the chat: what the server holds now (a wake turn may be running). */
	reread() {
		this.reads.push(Date.now());
		let items: SessionItem[] = [base];
		for (const message of this.stored)
			items = sessionItemsQueuedWithUser(items, message.text, message.id);
		if (this.wakeRunning)
			items = [
				...items,
				{ kind: "notice", id: SessionItemId("w1"), message: "", wake: true },
				{ kind: "agentMessage", id: SessionItemId("wa"), text: "wake answer" },
			];
		const received: View = {
			agentSessionId: "chat",
			items,
			hasOlderItems: false,
			turnStatus: this.wakeRunning ? "running" : "idle",
		};
		const next = reconcileOpenView({
			current: this.view,
			received,
			progressFresh: false,
			stopRequested: false,
			sends: this.sends,
			now: Date.now(),
		});
		if (next) this.view = next;
		this.sends = sendsAfterView(this.sends, received.items, Date.now());
	}

	shown(id: string) {
		return this.view.items.filter(
			(item) => item.kind === "userMessage" && item.id === id,
		);
	}
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("sendReadDelayMs", () => {
	it("checks at 2 s, then backs off 1, 2, 4, 8 and at most 15 s", () => {
		expect(SEND_CHECK_FIRST_MS).toBe(2_000);
		expect([0, 1, 2, 3, 4, 5, 6, 9].map(sendReadDelayMs)).toEqual([
			2_000, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000,
		]);
	});
});

describe("a send with a dead socket still shows up", () => {
	it("stays visible while unconfirmed, is read for over HTTP until the server holds its id, then shows once", () => {
		const page = new DeadSocketPage();
		page.send("m1", "deploy it");
		expect(page.shown("m1")).toHaveLength(1);
		// Nothing arrives by socket. The server stores it after 3.5 s.
		vi.advanceTimersByTime(2_000);
		expect(page.reads).toHaveLength(1);
		expect(page.shown("m1")).toHaveLength(1); // read lacked it: still there
		page.commit("m1", "deploy it"); // stored now (t = 2 s)
		vi.advanceTimersByTime(1_000);
		expect(page.reads).toHaveLength(2);
		const confirmed = page.shown("m1");
		expect(confirmed).toHaveLength(1);
		expect(
			(confirmed[0] as { sendFailed?: string }).sendFailed,
		).toBeUndefined();
		// Confirmed: no more reads for it.
		vi.advanceTimersByTime(60_000);
		expect(page.reads).toHaveLength(2);
	});

	it("keeps reading with backoff while the server has not stored it, never dropping it", () => {
		const page = new DeadSocketPage();
		page.send("m1", "yes");
		vi.advanceTimersByTime(60_000);
		// 2 s, +1, +2, +4, +8, +15, +15, ... within a minute.
		expect(page.reads.length).toBeGreaterThanOrEqual(6);
		expect(page.shown("m1")).toHaveLength(1);
		expect(
			page.reads
				.map((at, index) =>
					index ? at - (page.reads[index - 1] as number) : at - 0,
				)
				.slice(1, 6),
		).toEqual([1_000, 2_000, 4_000, 8_000, 15_000]);
	});

	it("a send during a wake turn: the view read while the wake runs lacks it, a later one holds it, and it is visible throughout", () => {
		const page = new DeadSocketPage();
		page.wakeRunning = true;
		page.send("m1", "approve");
		vi.advanceTimersByTime(2_000); // read #1 while the wake runs: lacks the message
		expect(page.shown("m1")).toHaveLength(1);
		vi.advanceTimersByTime(1_000);
		expect(page.shown("m1")).toHaveLength(1);
		page.commit("m1", "approve");
		vi.advanceTimersByTime(2_000);
		const shown = page.shown("m1");
		expect(shown).toHaveLength(1);
		expect((shown[0] as { sendFailed?: string }).sendFailed).toBeUndefined();
	});

	it("two identical short messages in a row both stay visible and are each confirmed by their own id", () => {
		const page = new DeadSocketPage();
		page.send("m1", "yes");
		vi.advanceTimersByTime(500);
		page.send("m2", "yes");
		page.commit("m1", "yes"); // only the first is stored yet
		vi.advanceTimersByTime(2_000);
		expect(page.shown("m1")).toHaveLength(1);
		expect(page.shown("m2")).toHaveLength(1);
		page.commit("m2", "yes");
		vi.advanceTimersByTime(3_000);
		expect(page.shown("m1")).toHaveLength(1);
		expect(page.shown("m2")).toHaveLength(1);
		expect(
			page.view.items.filter((item) => item.kind === "userMessage"),
		).toHaveLength(2);
	});

	it("an unconfirmed send shows as an ordinary sent message, with no pending state, until the generous timeout", () => {
		const page = new DeadSocketPage();
		page.send("m1", "yes");
		vi.advanceTimersByTime(SEND_NOT_ANSWERED_AFTER_MS - 1_000);
		expect(page.shown("m1")).toHaveLength(1);
		expect(page.shown("m1")[0]).not.toHaveProperty("sendFailed");
		expect(page.shown("m1")[0]).not.toHaveProperty("sending");
	});

	it("an unconfirmed send is marked not delivered only after the timeout, once, without a duplicate", () => {
		const page = new DeadSocketPage();
		page.send("m1", "yes");
		vi.advanceTimersByTime(SEND_NOT_ANSWERED_AFTER_MS + 2_000);
		expect(page.shown("m1")).toHaveLength(1);
		expect(page.shown("m1")[0]).toMatchObject({ sendFailed: "no-answer" });
	});

	it("when the server row arrives the optimistic row is replaced, not doubled, and carries no failure mark", () => {
		const page = new DeadSocketPage();
		page.send("m1", "yes");
		vi.advanceTimersByTime(SEND_NOT_ANSWERED_AFTER_MS + 500);
		page.commit("m1", "yes");
		vi.advanceTimersByTime(20_000);
		expect(page.shown("m1")).toHaveLength(1);
		expect(page.shown("m1")[0]).not.toHaveProperty("sendFailed");
	});
});
