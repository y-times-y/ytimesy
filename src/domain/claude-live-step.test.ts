import { describe, expect, it } from "vitest";
import { createClaudeLiveStep } from "./claude-live-step";
import { SessionItemId } from "./ids";
import { liveStepLabel, liveStepOf } from "./live-step";
import {
	compactTimelineItems,
	type SessionItem,
	showTurnWorking,
} from "./session-item";

// The lines the real Claude Code (2.1.357) prints with --include-partial-messages.
const stream = (event: object, more: object = {}) =>
	JSON.stringify({
		type: "stream_event",
		event,
		parent_tool_use_id: null,
		...more,
	});
const REQUESTING = JSON.stringify({
	type: "system",
	subtype: "status",
	status: "requesting",
});
const begins = (block: object, more: object = {}) =>
	stream({ type: "content_block_start", index: 0, content_block: block }, more);
const json = (partial_json: string) =>
	stream({
		type: "content_block_delta",
		index: 0,
		delta: { type: "input_json_delta", partial_json },
	});
const full = (block: object) =>
	JSON.stringify({ type: "assistant", message: { id: "m", content: [block] } });
const said: SessionItem = {
	kind: "agentMessage",
	id: SessionItemId("a"),
	text: "I will write a script.",
};

function chat() {
	let now = 1_000;
	const step = createClaudeLiveStep("t", () => now);
	let items: readonly SessionItem[] = [said];
	return {
		read(...lines: string[]) {
			for (const line of lines) items = step.line(items, line);
			return this;
		},
		later(ms: number) {
			now += ms;
			return this;
		},
		clear() {
			items = step.clear(items);
			return this;
		},
		get items() {
			return items;
		},
		get label() {
			const live = liveStepOf(items);
			return live ? liveStepLabel(live, now) : null;
		},
	};
}

describe("what Claude Code is doing before anything of it is shown", () => {
	it("counts the thinking from when the model was asked", () => {
		const it = chat().read(REQUESTING);
		expect(it.label).toBe("Thinking");
		it.later(8_000).read(begins({ type: "thinking", thinking: "" }));
		expect(it.label).toBe("Thinking, 8s");
		expect(it.later(77_000).label).toBe("Thinking, 1m 25s");
	});

	it("counts the lines of a command as it is written, whatever way it is cut", () => {
		const it = chat().read(
			REQUESTING,
			begins({ type: "tool_use", id: "x", name: "Bash", input: {} }),
		);
		expect(it.label).toBe("Writing a command");
		// A line break is `\n` in the JSON, here cut in half; `\\n` is a backslash and an n.
		it.read(json('{"command":"cat\\'), json("na\\nb\\\\n"));
		expect(it.label).toBe("Writing a command, 3 lines");
		it.read(full({ type: "tool_use", id: "x", name: "Bash", input: {} }));
		expect(it.label).toBeNull();
		expect(it.items).toEqual([said]);
	});

	it("says only that it writes for another tool", () => {
		const it = chat().read(
			begins({ type: "tool_use", id: "x", name: "mcp__ytimesy__canvas" }),
			json('"a\\nb"'),
		);
		expect(it.label).toBe("Writing, 2 lines");
	});

	it("gives way to its words, and leaves nothing when the turn ends", () => {
		const it = chat().read(REQUESTING, begins({ type: "text", text: "" }));
		expect(it.items).toEqual([said]);
		expect(chat().read(REQUESTING).clear().items).toEqual([said]);
	});

	it("does not take a helper's thinking for its own", () => {
		const it = chat().read(
			begins({ type: "thinking" }, { parent_tool_use_id: "toolu_1" }),
		);
		expect(it.items).toEqual([said]);
	});

	it("changes nothing when nothing new is known", () => {
		const it = chat().read(
			begins({ type: "tool_use", id: "x", name: "Bash" }),
			json('{"command":"a'),
		);
		const before = it.items;
		it.read(json("bc"));
		expect(it.items).toBe(before);
	});

	it("is never an item of the thread, only its working line", () => {
		const it = chat().read(REQUESTING);
		expect(compactTimelineItems(it.items)).toEqual([said]);
		expect(showTurnWorking(it.items, "running")).toBe(true);
		expect(showTurnWorking(it.items, "idle")).toBe(false);
		expect(showTurnWorking([said], "running")).toBe(false);
	});
});
