import { describe, expect, it } from "vitest";
import {
	claudeCodePrompt,
	UNFINISHED_REQUEST_NOTE,
	withoutUnfinishedRequests,
} from "./claude-code-stream";

const user = (text: string) => ({ role: "user", content: text });
const assistant = (text: string) => ({ role: "assistant", content: text });

/** The prompt a turn sends, as the computer's Claude Code turn builds it. */
function promptOf(
	messages: readonly { role: string; content: unknown }[],
	resuming: boolean,
) {
	const { messages: asked, unfinished } = withoutUnfinishedRequests(messages);
	const prompt = claudeCodePrompt(asked, resuming);
	return unfinished ? `${UNFINISHED_REQUEST_NOTE}\n\n${prompt}` : prompt;
}

describe("a request the person stopped is never asked again", () => {
	it("keeps only the new message, with one short note, after a stopped request", () => {
		// The stopped turn left its user message with no answer after it.
		const prompt = promptOf(
			[assistant("done"), user("run sleep 90"), user("Reply with exactly: ok")],
			true,
		);
		expect(prompt).not.toContain("sleep 90");
		expect(prompt).toContain("Reply with exactly: ok");
		expect(prompt.split(UNFINISHED_REQUEST_NOTE)).toHaveLength(2);
		expect(prompt.endsWith("Reply with exactly: ok")).toBe(true);
	});

	it("says nothing when the earlier request was answered", () => {
		const prompt = promptOf([user("one"), assistant("a"), user("two")], true);
		expect(prompt).toBe("two");
	});

	it("does not repeat the note once the new request has been answered", () => {
		const first = promptOf([user("run sleep 90"), user("ok?")], true);
		expect(first).toContain(UNFINISHED_REQUEST_NOTE);
		// The new turn completed: an answer follows it, so the next turn is clean.
		const later = promptOf(
			[user("run sleep 90"), user("ok?"), assistant("ok"), user("next")],
			true,
		);
		expect(later).toBe("next");
	});

	it("covers several unfinished requests with one note", () => {
		const prompt = promptOf(
			[user("alpha"), user("beta"), user("gamma")],
			false,
		);
		expect(prompt.split(UNFINISHED_REQUEST_NOTE)).toHaveLength(2);
		expect(prompt).not.toContain("alpha");
		expect(prompt).not.toContain("beta");
		expect(prompt.endsWith("gamma")).toBe(true);
	});

	it("leaves a single new message and an empty history alone", () => {
		expect(withoutUnfinishedRequests([user("hi")])).toEqual({
			messages: [user("hi")],
			unfinished: false,
		});
		expect(withoutUnfinishedRequests([])).toEqual({
			messages: [],
			unfinished: false,
		});
	});

	it("says it in a short plain line", () => {
		expect(UNFINISHED_REQUEST_NOTE.length).toBeLessThan(200);
		expect(UNFINISHED_REQUEST_NOTE).toMatch(/not resume or re-run/i);
	});
});
