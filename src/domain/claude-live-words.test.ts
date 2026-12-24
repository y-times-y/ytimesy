import { describe, expect, it } from "vitest";
import { createClaudeLiveWords } from "./claude-live-words";
import type { SessionItem } from "./session-item";

// The lines the real Claude Code (2.1.357) prints with --include-partial-messages.
const stream = (event: object, more: object = {}) =>
	JSON.stringify({ type: "stream_event", event, ...more });
const start = (id: string) =>
	stream({ type: "message_start", message: { id } });
const text = (index: number, words: string) =>
	stream({
		type: "content_block_delta",
		index,
		delta: { type: "text_delta", text: words },
	});
const thought = (index: number, words: string) =>
	stream({
		type: "content_block_delta",
		index,
		delta: { type: "thinking_delta", thinking: words },
	});
const full = (id: string, block: object) =>
	JSON.stringify({ type: "assistant", message: { id, content: [block] } });

function thread() {
	const words = createClaudeLiveWords("t");
	let items: readonly SessionItem[] = [];
	return {
		read(...lines: string[]) {
			for (const line of lines) items = words.line(items, line);
			return this;
		},
		/** The complete block, as the chat's event for it. */
		block(kind: "text" | "reasoning", said: string) {
			const taken = words.settle(items, kind, said);
			items = taken.items;
			return taken.shown;
		},
		cut() {
			items = words.cut(items);
			return this;
		},
		get shown() {
			return items.map((item) =>
				item.kind === "agentMessage"
					? `${item.streaming ? "writing" : "said"}: ${item.text}`
					: item.kind === "reasoning"
						? `${item.durationSeconds == null ? "thinking" : "thought"}: ${item.summaries.join("")}`
						: item.kind,
			);
		},
	};
}

describe("Claude Code's words as they arrive", () => {
	it("shows thinking, then the answer, and the complete blocks take their place", () => {
		const chat = thread().read(start("m1"), thought(0, "Hm"), thought(0, "."));
		expect(chat.shown).toEqual(["thinking: Hm."]);
		chat.read(full("m1", { type: "thinking", thinking: "Hm." }));
		expect(chat.block("reasoning", "Hm.")).toBe(true);
		chat.read(text(1, "The "), text(1, "shop"));
		expect(chat.shown).toEqual(["thought: Hm.", "writing: The shop"]);
		chat.read(full("m1", { type: "text", text: "The shop sells." }));
		expect(chat.block("text", "The shop sells.")).toBe(true);
		expect(chat.shown).toEqual(["thought: Hm.", "writing: The shop sells."]);
	});

	it("leaves a block that never streamed to the usual way", () => {
		const chat = thread().read(full("m1", { type: "text", text: "Hi" }));
		expect(chat.block("text", "Hi")).toBe(false);
		expect(chat.shown).toEqual([]);
	});

	it("takes back what a call that started over had written", () => {
		const again = thread().read(start("m1"), text(0, "The sh"), start("m2"));
		expect(again.shown).toEqual([]);
		expect(again.read(text(0, "The shop")).shown).toEqual([
			"writing: The shop",
		]);
		// Without a stream of its own: the complete message is another one.
		again.read(full("m3", { type: "text", text: "The shop." }));
		expect(again.block("text", "The shop.")).toBe(false);
		expect(again.shown).toEqual([]);
	});

	it("shows nothing for blank words, and none of a subagent's own", () => {
		expect(
			thread().read(
				start("m1"),
				text(0, "\n"),
				stream(
					{
						type: "content_block_delta",
						index: 1,
						delta: { type: "text_delta", text: "inner" },
					},
					{ parent_tool_use_id: "toolu_1" },
				),
			).shown,
		).toEqual([]);
	});

	it("cut by a message: the words stay, thinking alone does not", () => {
		expect(thread().read(start("m1"), text(0, "The sh")).cut().shown).toEqual([
			"said: The sh",
		]);
		const kept = thread().read(start("m1"), text(0, "The sh"));
		kept.read(full("m1", { type: "text", text: "The shop" }));
		kept.block("text", "The shop");
		expect(kept.cut().shown).toEqual(["writing: The shop"]);

		expect(thread().read(start("m1"), thought(0, "Hm")).cut().shown).toEqual(
			[],
		);
		const done = thread().read(start("m1"), thought(0, "Hm"));
		done.read(full("m1", { type: "thinking", thinking: "Hm" }));
		done.block("reasoning", "Hm");
		expect(done.cut().shown).toEqual([]);
	});

	it("a message read after a command keeps the thinking before it", () => {
		const chat = thread().read(start("m1"), thought(0, "Hm"));
		chat.read(full("m1", { type: "thinking", thinking: "Hm" }));
		chat.block("reasoning", "Hm");
		chat.read(full("m1", { type: "tool_use", id: "x", name: "Bash" }));
		expect(chat.cut().shown).toEqual(["thought: Hm"]);
	});
});
