import { describe, expect, it } from "vitest";
import { WAKE_OPENING_STEERED } from "./child-task-activity";
import { SessionItemId } from "./ids";
import { planPeerInjection, USER_FIRST_NOTE } from "./peer-inbox-injection";

const queued = (id: string, released: boolean | undefined) => ({
	id: `row-${id}`,
	message: `queued ${id}`,
	queued_send: {
		item: { kind: "userMessage" as const, id: SessionItemId(id), text: id },
		released,
	},
});

describe("planPeerInjection", () => {
	const history = [{ role: "user" as const, content: "hi" }];
	const options = { delivered: () => false, sentUserMessagesOnly: false };

	it("injects plain notices once, never one already in the history", () => {
		const rows = [
			{ id: "a", message: "hi", queued_send: null },
			{ id: "b", message: "news", queued_send: null },
		];
		const plan = planPeerInjection(rows, history, options);
		expect(plan.injected.map((m) => m.content)).toEqual(["hi", "news"]);
		expect(plan.delivering).toEqual(["a", "b"]);
	});

	it("keeps an unsent queued follow-up editable, and takes a released one", () => {
		const plan = planPeerInjection(
			[queued("q1", false), queued("q2", true)],
			history,
			options,
		);
		expect(plan.delivering).toEqual(["row-q2"]);
		expect(plan.users.map((item) => item.id)).toEqual(["q2"]);
	});

	it("takes only released queued messages for a Claude Code run's hooks", () => {
		const plan = planPeerInjection(
			[
				queued("q1", undefined),
				queued("q2", true),
				{ id: "n", message: "x", queued_send: null },
			],
			history,
			{ ...options, sentUserMessagesOnly: true },
		);
		expect(plan.delivering).toEqual(["row-q2"]);
	});

	it("reports the setup catch-up row but never injects it", () => {
		const plan = planPeerInjection(
			[{ id: "setup-catch-up:s", message: "ready", queued_send: null }],
			history,
			options,
		);
		expect(plan.catchUp).toBe(true);
		expect(plan.delivering).toEqual([]);
		expect(plan.injected).toEqual(history);
	});

	it("skips a queued message the timeline already shows but still accepts its row", () => {
		const plan = planPeerInjection([queued("q1", true)], history, {
			...options,
			delivered: (id) => id === "q1",
		});
		expect(plan.users).toEqual([]);
		expect(plan.delivering).toEqual(["row-q1"]);
		expect(plan.injected).toEqual(history);
	});
});

describe("the person's message comes first", () => {
	const history = [{ role: "user" as const, content: "wake 0" }];
	const options = { delivered: () => false, sentUserMessagesOnly: false };
	const wake = (id: string, body: string) => ({
		id,
		message: `${WAKE_OPENING_STEERED} Fold it into that reply.\n\n${body}`,
		queued_send: null,
	});

	it("a user message that arrived after a wake row is read before it", () => {
		const plan = planPeerInjection(
			[wake("w1", "A finished"), queued("u1", true)],
			history,
			options,
		);
		const texts = plan.injected.slice(1).map((m) => String(m.content));
		expect(texts[0]).toContain("queued u1");
		expect(texts[1]).toContain("A finished");
		expect(texts[1]).toContain(USER_FIRST_NOTE);
		expect(plan.delivering.sort()).toEqual(["row-u1", "w1"]);
	});

	it("two queued wakes become one follow-up message, nothing lost or repeated", () => {
		const plan = planPeerInjection(
			[wake("w1", "A finished"), wake("w2", "B needs you")],
			history,
			options,
		);
		const added = plan.injected.slice(1);
		expect(added).toHaveLength(1);
		const text = String(added[0]?.content);
		expect(text).toContain("A finished");
		expect(text).toContain("B needs you");
		expect(text.split(WAKE_OPENING_STEERED)).toHaveLength(2);
		expect(plan.delivering).toEqual(["w1", "w2"]);
		expect(text).not.toContain(USER_FIRST_NOTE);
	});

	it("keeps the order among several user messages, and leaves a single wake as it was", () => {
		const plan = planPeerInjection(
			[wake("w1", "A"), queued("u1", true), queued("u2", true)],
			history,
			options,
		);
		expect(plan.users.map((u) => u.id)).toEqual(["u1", "u2"]);
		expect(String(plan.injected[1]?.content)).toContain("queued u1");
		expect(String(plan.injected[2]?.content)).toContain("queued u2");
		expect(String(plan.injected[3]?.content)).toContain("A");
	});

	it("a message from a second chat (a steering or peer notice) keeps its place after the person's", () => {
		const plan = planPeerInjection(
			[
				{ id: "p1", message: "From thread X: hello", queued_send: null },
				queued("u1", true),
			],
			history,
			options,
		);
		expect(String(plan.injected[1]?.content)).toContain("queued u1");
		expect(String(plan.injected[2]?.content)).toContain("From thread X");
	});

	it("a Claude Code run's hooks take the person's released message alone, and never a wake", () => {
		const plan = planPeerInjection(
			[wake("w1", "A"), queued("u1", true)],
			history,
			{ ...options, sentUserMessagesOnly: true },
		);
		expect(plan.delivering).toEqual(["row-u1"]);
	});

	it("a wake the crew queued as a send is an event: no user bubble, no user note, read after the person", () => {
		const queuedWake = {
			id: "row-w",
			message:
				"\u2063ytimesy-child-event:y2:1\nSomething changed in this project's threads.\n\nA finished",
			queued_send: {
				item: {
					kind: "userMessage" as const,
					id: SessionItemId("w"),
					text: "\u2063ytimesy-child-event:y2:1\nSomething changed in this project's threads.\n\nA finished",
				},
				released: true,
			},
		};
		const plan = planPeerInjection(
			[queuedWake, queued("u1", true)],
			history,
			options,
		);
		expect(plan.users.map((u) => u.id)).toEqual(["u1"]);
		expect(plan.delivering).toEqual(["row-w", "row-u1"]);
		const added = plan.injected.slice(1).map((m) => String(m.content));
		expect(added[0]).toContain("queued u1");
		expect(added[1]).toContain(USER_FIRST_NOTE);
		expect(
			added.filter((m) => m.includes("The user sent this message")),
		).toHaveLength(1);
		const alone = planPeerInjection([queuedWake], history, options);
		expect(alone.users).toEqual([]);
		const hooks = planPeerInjection([queuedWake], history, {
			...options,
			sentUserMessagesOnly: true,
		});
		expect(hooks.delivering).toEqual([]);
	});

	it("shows a local helper's report read mid-turn as its own message of the transcript, in order", () => {
		const report = (id: string, n: number) => ({
			id,
			message: `Agent ${n} (researcher) finished:\n\n${id}-OK`,
			queued_send: null,
		});
		const plan = planPeerInjection(
			[report("ALPHA", 1), report("BETA", 2)],
			history,
			options,
		);
		expect(plan.users.map((item) => item.text)).toEqual([
			"Agent 1 (researcher) finished:\n\nALPHA-OK",
			"Agent 2 (researcher) finished:\n\nBETA-OK",
		]);
		expect(new Set(plan.users.map((item) => item.id)).size).toBe(2);
		// The model still reads each once, and a report already in the transcript is not added twice.
		expect(plan.injected.map((m) => m.content)).toHaveLength(3);
		const again = planPeerInjection([report("ALPHA", 1)], history, {
			...options,
			delivered: (id) => plan.users.some((item) => item.id === id),
		});
		expect(again.users).toEqual([]);
	});
});
