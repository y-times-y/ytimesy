import { applyApiProgress } from "./api-progress";
import type { SessionItem } from "./session-item";

type Kind = "text" | "reasoning";
type Block = { id: string; kind: Kind; text: string; startedAt: number };

/**
 * Claude Code's answer as it is written (`--include-partial-messages`): its
 * words and thinking go into the thread as they arrive. The CLI prints each
 * block again once it is complete; that one takes the live one's place instead
 * of being added a second time.
 */
export function createClaudeLiveWords(turnId: string) {
	let message = "";
	/** Blocks still being written, by their index in the message. */
	const open = new Map<number, Block>();
	/** The message's thinking, while it has written nothing else. */
	let thoughts: string[] = [];
	const without = (items: readonly SessionItem[], ids: string[]) =>
		ids.length
			? applyApiProgress(items, turnId, { type: "retract", ids })
			: items;
	/** Another message begins: blocks never completed belong to a call that started over. */
	const begin = (items: readonly SessionItem[], id: string) => {
		if (id === message) return items;
		const lost = [...open.values()].map((block) => block.id);
		open.clear();
		thoughts = [];
		message = id;
		return without(items, lost);
	};
	return {
		/** Every line the CLI prints, before the chat's events for it are applied. */
		line(items: readonly SessionItem[], line: string): readonly SessionItem[] {
			const streamed = line.includes('"stream_event"');
			if (!streamed && !line.includes('"assistant"')) return items;
			let printed: {
				type?: string;
				parent_tool_use_id?: unknown;
				message?: { id?: unknown; content?: unknown };
				event?: {
					type?: string;
					index?: number;
					message?: { id?: unknown };
					delta?: { type?: string; text?: unknown; thinking?: unknown };
				};
			};
			try {
				printed = JSON.parse(line);
			} catch {
				return items;
			}
			if (printed.parent_tool_use_id) return items;
			if (printed.type === "assistant") {
				const next = begin(items, String(printed.message?.id));
				const content = printed.message?.content;
				if (
					Array.isArray(content) &&
					content.some((block) => block?.type === "tool_use")
				)
					thoughts = [];
				return next;
			}
			const event = printed.type === "stream_event" ? printed.event : undefined;
			if (event?.type === "message_start")
				return begin(items, String(event.message?.id));
			if (event?.type !== "content_block_delta") return items;
			const { delta, index = 0 } = event;
			const kind =
				delta?.type === "text_delta"
					? "text"
					: delta?.type === "thinking_delta"
						? "reasoning"
						: null;
			const words = kind === "text" ? delta?.text : delta?.thinking;
			if (!kind || typeof words !== "string" || !words) return items;
			const block = open.get(index) ?? {
				id: `cc-${message}-${index}`,
				kind,
				text: "",
				startedAt: Date.now(),
			};
			open.set(index, block);
			// Nothing is shown until there is something to read.
			const shown = Boolean(block.text.trim());
			block.text += words;
			if (!block.text.trim()) return items;
			if (kind === "text") thoughts = [];
			else if (!shown) thoughts.push(block.id);
			return applyApiProgress(items, turnId, {
				type: kind === "text" ? "text-delta" : "reasoning-delta",
				id: block.id,
				text: shown ? words : block.text,
			});
		},
		/** A complete block: `shown` when it took the place of its live words. */
		settle(
			items: readonly SessionItem[],
			kind: Kind,
			text: string,
		): { items: readonly SessionItem[]; shown: boolean } {
			const found = [...open].find(([, block]) => block.kind === kind);
			if (!found?.[1].text.trim()) return { items, shown: false };
			const [index, block] = found;
			open.delete(index);
			const id = `${turnId}:${block.id}`;
			return {
				shown: true,
				items: items.map((item) =>
					item.id !== id
						? item
						: item.kind === "agentMessage"
							? { ...item, text }
							: item.kind === "reasoning"
								? {
										...item,
										summaries: [text],
										durationSeconds: Math.round(
											(Date.now() - block.startedAt) / 1000,
										),
									}
								: item,
				),
			};
		},
		/**
		 * The CLI goes on with a message sent meanwhile. Words it had written stay,
		 * before that message; a call that had only thought leaves nothing.
		 */
		cut(items: readonly SessionItem[]): readonly SessionItem[] {
			const kept = new Set(
				[...open.values()]
					.filter((block) => block.kind === "text")
					.map((block) => `${turnId}:${block.id}`),
			);
			const gone = [
				...thoughts,
				...[...open.values()]
					.filter((block) => block.kind === "reasoning")
					.map((block) => block.id),
			];
			open.clear();
			thoughts = [];
			return without(items, gone).map((item) =>
				kept.has(item.id) && item.kind === "agentMessage"
					? { ...item, streaming: false }
					: item,
			);
		},
	};
}
