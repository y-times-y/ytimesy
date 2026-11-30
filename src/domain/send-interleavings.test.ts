import { describe, expect, it } from "vitest";
import { SessionItemId } from "./ids";
import { reconcileOpenView } from "./open-view-reconcile";
import {
	itemsWithSendRegistered,
	SEND_NOT_ANSWERED_AFTER_MS,
	type SendRecord,
	type SessionItem,
	type SessionTurnStatus,
	sendsAfterView,
	sessionItemsQueuedWithUser,
	sessionWithoutFailedSend,
	UNCONFIRMED_SEND_GRACE_MS,
} from "./session-item";

/**
 * The person's message in the open chat, driven through every interleaving of
 * what can happen around a send: the optimistic item, the server committing
 * (or not yet), views read before and after the commit delivered in any
 * order (stale ones included), a view built while a wake turn runs, a failed
 * send, and time passing. The page keeps a record of what it sent; the rule is
 * the same one the real page uses (reconcileOpenView).
 */
type View = {
	agentSessionId: string;
	items: readonly SessionItem[];
	hasOlderItems: boolean;
	turnStatus: SessionTurnStatus;
};
type Event =
	| { kind: "send"; n: 1 | 2; queued?: boolean }
	| { kind: "commit"; n: 1 | 2 }
	| { kind: "fail"; n: 1 | 2 }
	| {
			kind: "view";
			has: readonly (1 | 2)[];
			status: SessionTurnStatus;
			wake: boolean;
	  }
	| { kind: "tick"; ms: number };

/** Both messages say the same words ('yes', 'continue'): only their ids tell them apart. */
let sameWords = false;
const text = (n: number) => (sameWords ? "yes" : `message ${n}`);
const id = (n: number) => `m${n}`;
const base: SessionItem = {
	kind: "agentMessage",
	id: SessionItemId("a0"),
	text: "earlier answer",
};

class Page {
	view: View = {
		agentSessionId: "chat",
		items: [base],
		hasOlderItems: false,
		turnStatus: "idle",
	};
	sends: SendRecord[] = [];
	/** Test of the tests: a page that keeps no record of its sends (the behaviour before). */
	unprotected = false;
	now = 1_800_000_000_000;
	committed = new Map<number, number>();
	failed = new Set<number>();
	sent: { n: number; at: number }[] = [];
	/** Confirmed within the grace period (a message the server stored long after is a different case). */
	confirmedEver = new Set<number>();

	apply(event: Event) {
		switch (event.kind) {
			case "send": {
				if (this.sent.some((entry) => entry.n === event.n)) return;
				const items = sessionItemsQueuedWithUser(
					this.view.items,
					text(event.n),
					id(event.n),
				);
				this.sent.push({ n: event.n, at: this.now });
				const registered = itemsWithSendRegistered(
					this.sends,
					items,
					id(event.n),
					this.now,
				);
				this.sends = registered.sends;
				this.view = {
					...this.view,
					turnStatus: "running",
					items: registered.items,
				};
				return;
			}
			case "commit":
				if (this.sent.some((entry) => entry.n === event.n))
					if (!this.committed.has(event.n))
						this.committed.set(event.n, this.now);
				return;
			case "fail": {
				if (!this.sent.some((entry) => entry.n === event.n)) return;
				this.failed.add(event.n);
				this.sends = this.sends.filter((send) => send.id !== id(event.n));
				this.view = sessionWithoutFailedSend(this.view, id(event.n), "idle");
				return;
			}
			case "tick":
				this.now += event.ms;
				return;
			case "view": {
				// A view holds only what the server had committed when it was read.
				// ...and may lag the newest commits (read before them), never old ones.
				const has = [...this.committed.entries()]
					.filter(
						([n, at]) =>
							event.has.includes(n as 1 | 2) || this.now - at > 20_000,
					)
					.sort(
						([a], [b]) =>
							this.sent.findIndex((entry) => entry.n === a) -
							this.sent.findIndex((entry) => entry.n === b),
					)
					.map(([n]) => n);
				let items: SessionItem[] = [base];
				for (const n of has)
					items = sessionItemsQueuedWithUser(items, text(n), id(n));
				if (event.wake)
					items = [
						...items,
						{
							kind: "notice",
							id: SessionItemId("w1"),
							message: "",
							wake: true,
						},
						{
							kind: "agentMessage",
							id: SessionItemId("a1"),
							text: "wake answer",
						},
					];
				const received: View = {
					agentSessionId: "chat",
					items,
					hasOlderItems: false,
					turnStatus: event.status,
				};
				const next = reconcileOpenView({
					current: this.view,
					received,
					progressFresh: false,
					stopRequested: false,
					sends: this.unprotected ? [] : this.sends,
					now: this.now,
				});
				if (next) this.view = next;
				// Confirmed by what the server's view held, not by what is shown.
				this.sends = sendsAfterView(this.sends, received.items, this.now);
				for (const n of has) {
					const sentAt =
						this.sent.find((entry) => entry.n === n)?.at ?? this.now;
					if (this.now - sentAt <= UNCONFIRMED_SEND_GRACE_MS)
						this.confirmedEver.add(n);
				}
				return;
			}
		}
	}

	visible(n: number) {
		return this.view.items.filter(
			(item) => item.kind === "userMessage" && item.id === id(n),
		).length;
	}

	/** The rule: a message that was sent stays shown exactly once until the person's send failed or it was never confirmed for the whole grace period. */
	violations(): string[] {
		const found: string[] = [];
		for (const { n, at } of this.sent) {
			if (this.failed.has(n)) {
				// The server may have stored it after all (the answer was lost): then it shows.
				if (this.visible(n) > 0 && !this.committed.has(n))
					found.push(`failed message ${n} still shown`);
				continue;
			}
			const unconfirmedExpired =
				!this.confirmedEver.has(n) && this.now - at > UNCONFIRMED_SEND_GRACE_MS;
			const shown = this.visible(n);
			if (shown > 1) found.push(`message ${n} shown ${shown} times`);
			if (shown === 0 && !unconfirmedExpired)
				found.push(`message ${n} missing`);
		}
		const order = this.sent
			.filter((entry) => !this.failed.has(entry.n))
			.map((entry) =>
				this.view.items.findIndex((item) => item.id === id(entry.n)),
			)
			.filter((index) => index >= 0);
		if (order.some((index, at) => at > 0 && index < (order[at - 1] ?? 0)))
			found.push("messages out of order");
		return found;
	}
}

const views: Event[] = [];
for (const has of [[], [1], [2], [1, 2]] as (1 | 2)[][])
	for (const status of ["idle", "running"] as const)
		views.push({ kind: "view", has, status, wake: false });
views.push({ kind: "view", has: [1], status: "running", wake: true });
const EVENTS: Event[] = [
	{ kind: "send", n: 1 },
	{ kind: "send", n: 2 },
	{ kind: "commit", n: 1 },
	{ kind: "commit", n: 2 },
	{ kind: "fail", n: 1 },
	{ kind: "tick", ms: SEND_NOT_ANSWERED_AFTER_MS + 1_000 },
	{ kind: "tick", ms: UNCONFIRMED_SEND_GRACE_MS + 1_000 },
	...views,
];

const label = (event: Event) =>
	event.kind === "view"
		? `view(${event.has.join("")},${event.status}${event.wake ? ",wake" : ""})`
		: event.kind === "tick"
			? `tick(${event.ms})`
			: `${event.kind}${event.n}`;

function run(sequence: readonly Event[]) {
	const page = new Page();
	for (const [index, event] of sequence.entries()) {
		page.apply(event);
		const problems = page.violations();
		if (problems.length)
			return `${problems.join("; ")} after ${JSON.stringify(sequence.slice(0, index + 1).map(label))}`;
	}
	return null;
}

describe("every interleaving around a send keeps the person's message", () => {
	it("all sequences up to four events", () => {
		const failures: string[] = [];
		const walk = (prefix: Event[]) => {
			if (prefix.length) {
				const problem = run(prefix);
				if (problem) {
					failures.push(problem);
					return;
				}
			}
			if (prefix.length === 4) return;
			for (const event of EVENTS) walk([...prefix, event]);
		};
		walk([]);
		expect(failures.slice(0, 5)).toEqual([]);
	});

	it("the same words sent twice: every sequence up to four events keeps both", () => {
		sameWords = true;
		try {
			const failures: string[] = [];
			const walk = (prefix: Event[]) => {
				if (prefix.length) {
					const problem = run(prefix);
					if (problem) {
						failures.push(problem);
						return;
					}
				}
				if (prefix.length === 4) return;
				for (const event of EVENTS) walk([...prefix, event]);
			};
			walk([]);
			expect(failures.slice(0, 5)).toEqual([]);
		} finally {
			sameWords = false;
		}
	});

	it("a large seeded sample of longer sequences (up to nine events)", () => {
		let seed = 20261128;
		const random = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296;
			return seed / 4294967296;
		};
		const failures: string[] = [];
		for (let round = 0; round < 6_000 && failures.length < 5; round++) {
			const length = 5 + Math.floor(random() * 5);
			const sequence = Array.from(
				{ length },
				() => EVENTS[Math.floor(random() * EVENTS.length)] as Event,
			);
			const problem = run(sequence);
			if (problem) failures.push(problem);
		}
		expect(failures).toEqual([]);
	});

	it("the same interleavings DO drop messages when the page keeps no record of its sends", () => {
		const page = new Page();
		page.unprotected = true;
		page.apply({ kind: "send", n: 1 });
		page.apply({ kind: "send", n: 2 });
		// A newer view (a wake turn's items after the base) that lacks both messages:
		// not an older state, so only the page's record of its sends keeps them.
		page.apply({ kind: "view", has: [], status: "running", wake: true });
		expect(page.violations().join(";")).toContain("missing");
	});

	it("marks a send not delivered, with one Retry, only once it is unconfirmed past the timeout", () => {
		const page = new Page();
		page.apply({ kind: "send", n: 1 });
		page.apply({ kind: "tick", ms: SEND_NOT_ANSWERED_AFTER_MS + 1_000 });
		page.apply({ kind: "view", has: [], status: "running", wake: false });
		const shown = page.view.items.find((item) => item.id === id(1));
		expect(shown).toMatchObject({
			kind: "userMessage",
			sendFailed: "no-answer",
		});
	});

	it("replaces the kept message in place once a view holds it (no sending state left)", () => {
		const page = new Page();
		page.apply({ kind: "send", n: 1 });
		page.apply({ kind: "tick", ms: SEND_NOT_ANSWERED_AFTER_MS + 1_000 });
		page.apply({ kind: "commit", n: 1 });
		page.apply({ kind: "view", has: [1], status: "running", wake: false });
		const shown = page.view.items.filter((item) => item.id === id(1));
		expect(shown).toHaveLength(1);
		expect((shown[0] as { sendFailed?: string }).sendFailed).toBeUndefined();
	});
});
