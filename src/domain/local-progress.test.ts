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
});
