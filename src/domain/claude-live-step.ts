import { SessionItemId } from "./ids";
import type { LiveStep } from "./live-step";
import type { SessionItem } from "./session-item";

type Printed = {
	type?: string;
	subtype?: string;
	status?: unknown;
	parent_tool_use_id?: unknown;
	message?: { content?: unknown };
	event?: {
		type?: string;
		content_block?: { type?: string; name?: string };
		delta?: { type?: string; text?: unknown; thinking?: unknown };
	};
};

/**
 * What Claude Code does while it shows nothing: it streams that it thinks
 * (without the thoughts) and a command's text as it writes it, which can take
 * over a minute. One item in the chat says so (`ReasoningItem.step`); the page
 * draws it as its working line, and it is gone as soon as there is more.
 */
export function createClaudeLiveStep(
	turnId: string,
	clock: () => number = Date.now,
) {
	const id = SessionItemId(`${turnId}:step`);
	let step: LiveStep | null = null;
	/** The JSON text of the call ended in a backslash: the next letter belongs to it. */
	let escaped = false;
	const set = (
		items: readonly SessionItem[],
		next: LiveStep | null,
	): readonly SessionItem[] => {
		if (next === step) return items;
		step = next;
		const rest = items.filter((item) => item.id !== id);
		return next
			? [...rest, { kind: "reasoning", id, summaries: [], step: next }]
			: rest;
	};
	const thinking = (items: readonly SessionItem[]) =>
		step?.doing === "thinking"
			? items
			: set(items, { doing: "thinking", startedAt: clock() });
	return {
		/** Every line the CLI prints, before anything of it is shown. */
		line(items: readonly SessionItem[], line: string): readonly SessionItem[] {
			if (!/"(stream_event|assistant|result|requesting)"/.test(line))
				return items;
			let printed: Printed;
			try {
				printed = JSON.parse(line);
			} catch {
				return items;
			}
			if (printed.parent_tool_use_id) return items;
			if (printed.type === "system")
				return printed.subtype === "status" && printed.status === "requesting"
					? thinking(items)
					: items;
			if (printed.type === "result") return set(items, null);
			if (printed.type === "assistant") {
				const content = printed.message?.content;
				// A complete thought is followed at once by what it was about.
				return Array.isArray(content) &&
					content.every((block) => /thinking/.test(String(block?.type)))
					? items
					: set(items, null);
			}
			if (printed.type !== "stream_event") return items;
			const { event } = printed;
			if (event?.type === "content_block_start") {
				const block = event.content_block;
				if (/thinking/.test(String(block?.type))) return thinking(items);
				if (block?.type !== "tool_use") return set(items, null);
				escaped = false;
				return set(items, {
					doing: block.name === "Bash" ? "command" : "call",
					startedAt: clock(),
					lines: 1,
				});
			}
			if (event?.type === "message_stop") return set(items, null);
			if (event?.type !== "content_block_delta") return items;
			const delta = event.delta as Record<string, unknown> | undefined;
			// Words, or thoughts it does show, speak for themselves.
			if (delta?.text || delta?.thinking) return set(items, null);
			const json = delta?.partial_json;
			if (typeof json !== "string" || !step || step.doing === "thinking")
				return items;
			let breaks = 0;
			for (const letter of json) {
				if (escaped && letter === "n") breaks++;
				escaped = !escaped && letter === "\\";
			}
			return breaks
				? set(items, { ...step, lines: (step.lines ?? 1) + breaks })
				: items;
		},
		/** The turn ends, or a message sent meanwhile is read. */
		clear: (items: readonly SessionItem[]) => set(items, null),
	};
}
