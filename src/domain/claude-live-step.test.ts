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
		unreachable(gone: boolean) {
			items = step.unreachable(items, gone);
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

/** As the Agent SDK 0.3.296 types it (SDKAPIRetryMessage). */
const retry = (error_status: number | null, more: object = {}) =>
	JSON.stringify({
		type: "system",
		subtype: "api_retry",
		attempt: 1,
		max_retries: 10,
		retry_delay_ms: 586,
		error_status,
		error: "unknown",
		uuid: "u",
		session_id: "s",
		...more,
	});
const NO_RESPONSE = {
	no_response: { waited_ms: 45_000, retry_wait_ms: 90_000 },
};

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

describe("what the chat says while Claude Code asks the model again", () => {
	it("says why, from what the failed request got", () => {
		const said = (line: string) => chat().read(REQUESTING, line).label;
		expect(said(retry(null))).toBe("Connection dropped, retrying");
		expect(said(retry(null, NO_RESPONSE))).toBe(
			"No answer from Claude yet, retrying",
		);
		for (const status of [429, 500, 503, 529])
			expect(said(retry(status))).toBe("Claude is busy, retrying");
		// Waiting for a plan to reset, or a refused login, is neither.
		expect(said(retry(429, { usage_limit: { resets_at: 1 } }))).toBe(
			"Thinking",
		);
		expect(said(retry(401))).toBe("Thinking");
	});

	it("stays while the next request is out, and is gone with the first of the answer", () => {
		const it = chat().read(REQUESTING).later(30_000).read(retry(null));
		it.read(REQUESTING);
		expect(it.label).toBe("Connection dropped, retrying");
		it.read(stream({ type: "message_start", message: { id: "m" } }));
		expect(it.label).toBe("Thinking");
		it.read(retry(null), begins({ type: "text", text: "" }));
		expect(it.items).toEqual([said]);
		it.read(retry(null), JSON.stringify({ type: "result" }));
		expect(it.items).toEqual([said]);
		expect(chat().read(retry(null)).clear().items).toEqual([said]);
	});

	it("says Claude cannot be reached only while that is measured", () => {
		const it = chat().read(REQUESTING).later(12_000).unreachable(true);
		expect(it.label).toBe("Can't reach Claude, still trying");
		// Back again: it still waits for the same answer.
		expect(it.unreachable(false).label).toBe("Thinking, 12s");
		// Claude Code's own word stands over the measurement.
		it.read(retry(503)).unreachable(true);
		expect(it.label).toBe("Claude is busy, retrying");
		// Nothing is asked of the model: nothing to say.
		expect(chat().unreachable(true).items).toEqual([said]);
	});

	it("names Claude in a cloud chat, whose connection is not the person's", () => {
		expect(
			liveStepLabel(
				{ doing: "retrying", why: "connection", startedAt: 0, cloud: true },
				1,
			),
		).toBe("Connection to Claude dropped, retrying");
	});

	it("is this turn's only: one left by an earlier turn says nothing", () => {
		const items = chat().read(retry(null)).items;
		expect(
			liveStepOf([
				...items,
				{ kind: "userMessage", id: SessionItemId("u2"), text: "next" },
			]),
		).toBeNull();
		// A message still waiting for its turn is not the start of one.
		expect(
			liveStepOf([
				...items,
				{
					kind: "userMessage",
					id: SessionItemId("u2"),
					text: "next",
					queued: true,
				},
			]),
		).not.toBeNull();
	});
});
