import { describe, expect, it } from "vitest";
import {
	mergeLocalTurnItems,
	parseLocalTurnProgress,
	viewSettledByLocalTurn,
} from "./local-progress";
import type { SessionItem } from "./session-item";

const user = { kind: "userMessage", id: "u1", text: "hi" } as SessionItem;
const earlier = {
	kind: "agentMessage",
	id: "a0",
	text: "before",
} as SessionItem;
const agent = (text: string) =>
	({
		kind: "agentMessage",
		id: "a1",
		text,
		phase: "final_answer",
	}) as SessionItem;

describe("the store's revision on a local turn's event", () => {
	it("keeps a whole-number revision and drops anything else", () => {
		const base = { sessionId: "s", turnId: "t", items: [user] };
		expect(parseLocalTurnProgress({ ...base, rev: 7 })?.rev).toBe(7);
		expect(parseLocalTurnProgress(base)).not.toHaveProperty("rev");
		for (const rev of [-1, 1.5, "7", null])
			expect(parseLocalTurnProgress({ ...base, rev })).not.toHaveProperty(
				"rev",
			);
	});
});

describe("a local turn's items shown before the server has them", () => {
	it("replaces the turn's tail with the runner's newer copy", () => {
		const merged = mergeLocalTurnItems([earlier, user], [user, agent("Hello")]);
		expect(merged).toEqual([earlier, user, agent("Hello")]);
	});

	it("keeps the chat's earlier items and grows with the stream", () => {
		const shown = [earlier, user, agent("Hel")];
		expect(mergeLocalTurnItems(shown, [user, agent("Hello there")])).toEqual([
			earlier,
			user,
			agent("Hello there"),
		]);
	});

	it("keeps a message sent mid-turn shown as waiting while the runner's copy replaces the tail", () => {
		const waiting = {
			kind: "userMessage",
			id: "q1",
			text: "sent while it runs",
			queued: true,
		} as SessionItem;
		const tool = {
			kind: "dynamicToolCall",
			id: "t1",
			tool: "bash",
		} as unknown as SessionItem;
		expect(mergeLocalTurnItems([earlier, user, waiting], [user, tool])).toEqual(
			[earlier, user, tool, waiting],
		);
		// Nothing new in the runner's copy: still no change, the waiting message does not count as growth.
		expect(
			mergeLocalTurnItems([earlier, user, tool, waiting], [user, tool]),
		).toBeNull();
		// The runner's copy now holds it as sent: shown once, no longer waiting.
		const sent = { ...waiting, queued: undefined } as SessionItem;
		expect(
			mergeLocalTurnItems([earlier, user, tool, waiting], [user, tool, sent]),
		).toEqual([earlier, user, tool, sent]);
	});

	it("never takes a message sent after the turn off the screen when that turn's last copy is applied again", () => {
		// The page holds a wake's hidden start as an empty notice; the runner's
		// copy holds its whole text, so it always reads as the longer one.
		const wakeNotice = {
			kind: "notice",
			id: "w1",
			message: "",
			wake: true,
		} as SessionItem;
		const wakeStart = {
			kind: "userMessage",
			id: "w1",
			text: "\u2063ytimesy-child-event:y2:1\nA long note. ".repeat(20),
		} as SessionItem;
		const sent = {
			kind: "userMessage",
			id: "u2",
			text: "sent after it",
		} as SessionItem;
		const merged = mergeLocalTurnItems(
			[earlier, wakeNotice, sent],
			[wakeStart, agent("NOTHING_TO_REPORT")],
		);
		expect(merged?.at(-1)).toEqual(sent);
		// The newer turn's own items stay too, and its size does not count for the older one.
		const reply = { ...agent("Hello"), id: "a2" } as SessionItem;
		expect(
			mergeLocalTurnItems(
				[earlier, user, sent, reply],
				[user, agent("Longer than nothing")],
			),
		).toEqual([earlier, user, agent("Longer than nothing"), sent, reply]);
	});

	it("does not bring back a waiting message the person removed", () => {
		const tool = {
			kind: "dynamicToolCall",
			id: "t1",
			tool: "bash",
		} as unknown as SessionItem;
		// The view no longer holds it (removed): the runner's next copy never adds it.
		expect(mergeLocalTurnItems([earlier, user], [user, tool])).toEqual([
			earlier,
			user,
			tool,
		]);
	});

	it("never rolls the view back to an older copy", () => {
		const shown = [earlier, user, agent("Hello there")];
		expect(mergeLocalTurnItems(shown, [user, agent("Hello")])).toBeNull();
		expect(mergeLocalTurnItems(shown, [user, agent("Hello there")])).toBeNull();
	});

	it("ignores a turn whose first item the view does not hold", () => {
		expect(mergeLocalTurnItems([earlier], [user, agent("Hello")])).toBeNull();
	});

	it("accepts only well-formed events", () => {
		expect(parseLocalTurnProgress(null)).toBeNull();
		expect(parseLocalTurnProgress({ sessionId: "s", turnId: "t" })).toBeNull();
		expect(
			parseLocalTurnProgress({ sessionId: "s", turnId: "t", items: [{}] }),
		).toBeNull();
		expect(
			parseLocalTurnProgress({
				sessionId: "s",
				turnId: "t",
				items: [user],
				settled: "completed",
			}),
		).toEqual({
			sessionId: "s",
			turnId: "t",
			items: [user],
			settled: "completed",
		});
	});

	it("keeps a refusal, which carries no items (a waiting message dropped after Stop)", () => {
		expect(
			parseLocalTurnProgress({
				sessionId: "s",
				turnId: "t",
				items: [],
				settled: "failed",
				refused: { code: "refused", message: "You stopped the run." },
			}),
		).toEqual({
			sessionId: "s",
			turnId: "t",
			items: [],
			settled: "failed",
			refused: { code: "refused", message: "You stopped the run." },
		});
	});

	it("keeps which waiting message a refusal is about", () => {
		expect(
			parseLocalTurnProgress({
				sessionId: "s",
				turnId: "t",
				items: [],
				refused: { code: "refused", message: "Dropped.", messageId: "m1" },
			})?.refused,
		).toEqual({ code: "refused", message: "Dropped.", messageId: "m1" });
		expect(
			parseLocalTurnProgress({
				sessionId: "s",
				turnId: "t",
				items: [],
				refused: { code: "refused", message: "Dropped.", messageId: 5 },
			})?.refused,
		).toEqual({ code: "refused", message: "Dropped." });
	});

	it("still ignores an empty event that refuses nothing", () => {
		expect(
			parseLocalTurnProgress({ sessionId: "s", turnId: "t", items: [] }),
		).toBeNull();
		expect(
			parseLocalTurnProgress({
				sessionId: "s",
				turnId: "t",
				items: [],
				refused: { code: 1 },
			}),
		).toBeNull();
	});
});

describe("the open chat when its turn on this computer settles", () => {
	const reply = agent("done");
	const next = { kind: "userMessage", id: "u2", text: "next" } as SessionItem;
	const running = { turnStatus: "running" as const, items: [earlier, user] };

	it("leaves running at once, with the turn's settled items", () => {
		expect(
			viewSettledByLocalTurn(running, {
				sessionId: "s",
				turnId: "t",
				items: [user, reply],
				settled: "completed",
			}),
		).toEqual({ turnStatus: "completed", items: [earlier, user, reply] });
	});

	it("a stopped turn ends as completed and a failed one as failed", () => {
		const event = { sessionId: "s", turnId: "t", items: [user] };
		expect(
			viewSettledByLocalTurn(running, { ...event, settled: "cancelled" })
				?.turnStatus,
		).toBe("completed");
		expect(
			viewSettledByLocalTurn(running, { ...event, settled: "failed" })
				?.turnStatus,
		).toBe("failed");
	});

	it("never settles a newer turn: the event's turn must be the open chat's last", () => {
		expect(
			viewSettledByLocalTurn(
				{ turnStatus: "running", items: [earlier, user, reply, next] },
				{
					sessionId: "s",
					turnId: "t",
					items: [user, reply],
					settled: "completed",
				},
			),
		).toBeNull();
	});

	it("a message shown waiting behind the turn stays after it", () => {
		const waiting = { ...next, queued: true } as SessionItem;
		expect(
			viewSettledByLocalTurn(
				{ turnStatus: "running", items: [earlier, user, waiting] },
				{
					sessionId: "s",
					turnId: "t",
					items: [user, reply],
					settled: "completed",
				},
			),
		).toEqual({
			turnStatus: "completed",
			items: [earlier, user, reply, waiting],
		});
	});

	it("changes nothing for a view that is not running, an event still running, or a turn not shown", () => {
		const done = {
			sessionId: "s",
			turnId: "t",
			items: [user, reply],
			settled: "completed" as const,
		};
		expect(
			viewSettledByLocalTurn({ turnStatus: "completed", items: [user] }, done),
		).toBeNull();
		expect(
			viewSettledByLocalTurn(running, { ...done, settled: undefined }),
		).toBeNull();
		expect(
			viewSettledByLocalTurn({ turnStatus: "running", items: [earlier] }, done),
		).toBeNull();
	});
});

describe("a next message suggestion from a chat on this computer", () => {
	const event = {
		sessionId: "s",
		turnId: "t",
		items: [],
		suggestion: { chatId: "s", messageId: "m", text: "Run the tests" },
	};

	it("comes through with no items", () => {
		expect(parseLocalTurnProgress(event)?.suggestion).toEqual(event.suggestion);
	});

	it("is dropped when malformed", () => {
		expect(
			parseLocalTurnProgress({ ...event, suggestion: { text: "x" } }),
		).toBeNull();
	});
});
