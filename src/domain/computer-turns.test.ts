import { expect, it } from "vitest";
import { COMPUTER_WORD_MS, createComputerTurns } from "./computer-turns";

function clock() {
	let at = 1_000;
	const turns = createComputerTurns(() => at);
	return { turns, pass: (ms: number) => (at += ms) };
}

it("says what the store last said, and nothing of a chat it never named", () => {
	const { turns } = clock();
	expect(turns.of("a")).toBeUndefined();
	turns.heard("a", "running");
	expect(turns.of("a")).toBe("running");
	turns.heard("a", "ended");
	expect(turns.of("a")).toBe("ended");
	expect(turns.of(null)).toBeUndefined();
});

it("a read begun before the turn ended cannot say it still runs", () => {
	const { turns } = clock();
	const list = turns.ask();
	const page = turns.ask();
	turns.heard("a", "ended");
	turns.listed(new Map([["a", "running"]]), list);
	turns.heard("a", "running", page);
	expect(turns.of("a")).toBe("ended");
});

it("a read begun before a turn started cannot take its word away", () => {
	const { turns } = clock();
	const list = turns.ask();
	turns.heard("a", "running");
	turns.listed(new Map(), list);
	expect(turns.of("a")).toBe("running");
	turns.listed(new Map([["a", "ended"]]), list);
	expect(turns.of("a")).toBe("running");
});

// The opposite failure: a chat stuck on Working.
it("has no word for a chat that left the list, moved, or whose computer is gone", () => {
	const { turns } = clock();
	turns.heard("a", "running");
	turns.listed(new Map(), turns.ask());
	expect(turns.of("a"), "left the list").toBeUndefined();
	turns.heard("a", "running");
	turns.forget("a");
	expect(turns.of("a"), "moved").toBeUndefined();
	turns.heard("a", "running");
	turns.gone();
	expect(turns.of("a"), "gone").toBeUndefined();
});

it("lapses when nobody repeats it", () => {
	const { turns, pass } = clock();
	turns.heard("a", "running");
	pass(COMPUTER_WORD_MS);
	expect(turns.of("a")).toBe("running");
	pass(1);
	expect(turns.of("a")).toBeUndefined();
});
