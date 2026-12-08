import { describe, expect, it } from "vitest";
import { mergeLocalTurnItems, parseLocalTurnProgress } from "./local-progress";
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
