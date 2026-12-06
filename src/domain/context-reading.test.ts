import { describe, expect, it } from "vitest";
import {
	CONTEXT_OVERHEAD_TOKENS,
	contextReading,
	fallbackContextWindow,
} from "./context-reading";
import { SessionItemId } from "./ids";
import type { SessionItem } from "./session-item";

const id = (n: number) => SessionItemId(`i${n}`);
const user = (
	n: number,
	text: string,
	used?: number,
	window: number | null = 1_000_000,
): SessionItem => ({
	kind: "userMessage",
	id: id(n),
	text,
	...(used === undefined
		? {}
		: {
				contextUsage: {
					context: { last: { totalTokens: used }, modelContextWindow: window },
					compacting: false,
				},
			}),
});
const agent = (n: number, text: string): SessionItem => ({
	kind: "agentMessage",
	id: id(n),
	text,
});

describe("context reading", () => {
	it("is empty for a chat with no messages", () => {
		expect(contextReading({ items: [], capacity: 200_000 })).toEqual({
			kind: "empty",
		});
	});
	it("uses the measured last-call total over the window the runner reports", () => {
		const r = contextReading({
			items: [user(1, "hi", 120_000), agent(2, "hello")],
			capacity: 200_000,
		});
		expect(r).toMatchObject({
			kind: "reading",
			used: 120_000,
			window: 200_000,
			estimated: false,
		});
	});
	it("falls back to the window the run reported, then to the model family", () => {
		const reported = contextReading({ items: [user(1, "hi", 5_000, 900_000)] });
		expect(reported).toMatchObject({ window: 900_000, estimated: false });
		const family = contextReading({
			items: [user(1, "hi", 5_000, null)],
			modelId: "claude-opus-5-5",
		});
		expect(family).toMatchObject({
			window: fallbackContextWindow("claude-opus-5-5"),
		});
	});
	it("estimates from what is sent when nothing was measured (no usage at all)", () => {
		const r = contextReading({
			items: [user(1, "a".repeat(3500)), agent(2, "b".repeat(7000))],
			capacity: 200_000,
		});
		expect(r).toMatchObject({
			kind: "reading",
			estimated: true,
			used: CONTEXT_OVERHEAD_TOKENS + 1000 + 2000,
			window: 200_000,
		});
	});
	it("adds the messages after the last measure to a stale reading", () => {
		const r = contextReading({
			items: [
				user(1, "q", 50_000),
				agent(2, "a"),
				user(3, "x".repeat(3500)),
				agent(4, "y".repeat(3500)),
			],
			capacity: 200_000,
		});
		expect(r).toMatchObject({ estimated: true, used: 50_000 + 2000 });
	});
	it("drops after compaction: the newest measure wins", () => {
		const before = contextReading({
			items: [user(1, "q", 180_000), agent(2, "a")],
			capacity: 200_000,
		});
		const after = contextReading({
			items: [user(1, "q", 180_000), agent(2, "a"), user(3, "q2", 30_000)],
			capacity: 200_000,
		});
		expect(before).toMatchObject({ used: 180_000 });
		expect(after).toMatchObject({ used: 30_000, estimated: false });
	});
	it("takes a server-side Codex reading when the items carry none", () => {
		const r = contextReading({
			items: [user(1, "hi"), agent(2, "yo")],
			serverContext: {
				last: { totalTokens: 90_000 },
				modelContextWindow: 258_000,
			},
		});
		expect(r).toMatchObject({
			used: 90_000,
			window: 258_000,
			estimated: false,
		});
	});
	it("never exceeds the window and never has an unknown window", () => {
		const r = contextReading({
			items: [user(1, "q", 400_000)],
			capacity: 200_000,
		});
		expect(r).toMatchObject({ kind: "reading", percent: 100 });
		expect(contextReading({ items: [user(1, "q")] })).toMatchObject({
			window: fallbackContextWindow(undefined),
		});
	});
});
