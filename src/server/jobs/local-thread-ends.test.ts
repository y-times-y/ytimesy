import { describe, expect, it } from "vitest";
import { createThreadEnds, THREAD_END_KEPT_MS } from "./local-thread-ends";

function setup() {
	const state = { up: true, now: 1_000, sent: [] as string[] };
	const ends = createThreadEnds(
		(chatId, end) => {
			if (state.up) state.sent.push(`${chatId}:${end}`);
			return state.up;
		},
		() => state.now,
	);
	return { state, ends };
}

describe("a thread's end, told to the server", () => {
	it("is told once per turn, and not when there is nothing to say", () => {
		const { state, ends } = setup();
		ends.ended("t1", "a", () => "finished");
		ends.ended("t1", "a", () => "finished");
		ends.ended("t2", "a", () => null);
		expect(state.sent).toEqual(["a:finished"]);
	});

	it("waits for the connection, the newest of each thread only", () => {
		const { state, ends } = setup();
		state.up = false;
		ends.ended("t1", "a", () => "finished");
		ends.ended("t2", "a", () => "question");
		ends.ended("t3", "b", () => "failed");
		ends.ended("t4", "b", () => null);
		state.up = true;
		ends.up();
		ends.up();
		expect(state.sent).toEqual(["a:question"]);
	});

	it("is dropped when the connection comes back much later", () => {
		const { state, ends } = setup();
		state.up = false;
		ends.ended("t1", "a", () => "finished");
		state.up = true;
		state.now += THREAD_END_KEPT_MS + 1;
		ends.up();
		expect(state.sent).toEqual([]);
	});

	it("never throws into the turn", () => {
		const { state, ends } = setup();
		ends.ended("t1", "a", () => {
			throw new Error("store closed");
		});
		expect(state.sent).toEqual([]);
	});
});
