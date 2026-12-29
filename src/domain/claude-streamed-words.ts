import type { ApiAgentEvent } from "./api-agent-event";
import { maskSecretWindow, secretTextForms } from "./project-secret";

/**
 * Claude Code's answer as it is written, in a cloud chat. The SDK prints a
 * block only once it is complete, which kept the first word waiting for the
 * whole first paragraph or thought. The runner program (claude-agent-runner.ts)
 * asks for the pieces too and passes them on as its own lines:
 *
 * - `ytimesy_words` {message, block, kind, from, text}: words of a block still
 *   being written, `from` their place in it, a few times a second at most.
 * - `ytimesy_words` on the finished block's line {block, seconds}: which one it
 *   became.
 * - `ytimesy_words_gone` {message, blocks}: written by a call that started
 *   over; never finished.
 *
 * What the chat shows is the only state a step needs from the one before: a
 * piece is added only where the shown text ends, and the finished block adds
 * whatever is missing.
 */
export const CLAUDE_WORDS_LINE = "ytimesy_words";
export const CLAUDE_WORDS_GONE_LINE = "ytimesy_words_gone";
/** Printed by the runner program once the model answers after a retry. */
export const CLAUDE_ANSWERS_LINE = "ytimesy_answers";
/** The least time between two lines of words. */
export const CLAUDE_WORDS_EVERY_MS = 250;

export type ClaudeWordsKind = "text" | "reasoning";

export function claudeWordsId(message: unknown, block: unknown) {
	return `cc-words-${String(message)}-${String(block)}`;
}

/** The runner's half, as JavaScript source: `send(line)` prints one line. */
export const CLAUDE_WORDS_SENDER_SOURCE = `function createWords(send) {
	let message = "", timer = null, sentAt = 0;
	/** Blocks being written, by index: their kind, how much was sent, what waits. */
	const open = new Map();
	const flush = () => {
		clearTimeout(timer);
		timer = null;
		for (const [block, words] of open) {
			if (!words.waiting) continue;
			send({ type: ${JSON.stringify(CLAUDE_WORDS_LINE)}, message, block, kind: words.kind, from: words.sent, text: words.waiting });
			words.sent += words.waiting.length;
			words.waiting = "";
			sentAt = Date.now();
		}
	};
	const begin = (id) => {
		if (id === message) return;
		flush();
		const blocks = [...open.keys()];
		open.clear();
		if (blocks.length) send({ type: ${JSON.stringify(CLAUDE_WORDS_GONE_LINE)}, message, blocks });
		message = id;
	};
	return {
		/** A piece of a message: true when it was one (it is never printed itself). */
		piece(printed) {
			if (printed.type !== "stream_event") return false;
			const event = printed.event;
			if (printed.parent_tool_use_id || !event) return true;
			if (event.type === "message_start") begin(String(event.message?.id));
			if (event.type !== "content_block_delta") return true;
			const kind = event.delta?.type === "text_delta" ? "text" : event.delta?.type === "thinking_delta" ? "reasoning" : null;
			const text = kind === "text" ? event.delta.text : event.delta?.thinking;
			if (!kind || typeof text !== "string" || !text) return true;
			const words = open.get(event.index) ?? { kind, sent: 0, waiting: "", startedAt: Date.now() };
			open.set(event.index, words);
			words.waiting += text;
			const rest = sentAt + ${CLAUDE_WORDS_EVERY_MS} - Date.now();
			if (rest <= 0) flush();
			else timer ??= setTimeout(flush, rest);
			return true;
		},
		/** Any other message, before it is printed: with the block it finishes. */
		whole(printed) {
			flush();
			if (printed.type !== "assistant" || printed.parent_tool_use_id) return printed;
			begin(String(printed.message?.id));
			const content = printed.message?.content;
			if (!Array.isArray(content) || content.length !== 1) return printed;
			const kind = content[0]?.type === "text" ? "text" : content[0]?.type === "thinking" ? "reasoning" : null;
			const found = [...open].find(([, words]) => words.kind === kind);
			if (!found) return printed;
			open.delete(found[0]);
			return { ...printed, ${CLAUDE_WORDS_LINE}: { block: found[0], seconds: Math.round((Date.now() - found[1].startedAt) / 1000) } };
		},
	};
}`;

/** The step's half: what each piece and finished block adds to the chat. */
export class ClaudeStreamedWords {
	/** Each block as written so far, as far as this step has read it. */
	private readonly written = new Map<string, string>();
	constructor(
		private readonly shown: (id: string) => string | undefined,
		private readonly secrets: () => readonly string[],
	) {}

	/** Words of a block still being written; a tail that may begin a secret waits. */
	piece(words: {
		readonly id: string;
		readonly kind: ClaudeWordsKind;
		readonly from: number;
		readonly text: string;
	}): ApiAgentEvent[] {
		const before = words.from ? this.written.get(words.id) : "";
		// Read by an earlier step: the finished block brings what is missing.
		if (before === undefined || before.length !== words.from) return [];
		const text = before + words.text;
		this.written.set(words.id, text);
		return this.upTo(words, this.masked(text, true));
	}

	/** The block as it was finished. */
	finished(
		block: {
			readonly id: string;
			readonly kind: ClaudeWordsKind;
			readonly text: string;
		},
		seconds: number,
	): ApiAgentEvent[] {
		this.written.delete(block.id);
		const text = this.masked(block.text, false);
		const shown = this.shown(block.id) ?? "";
		const events =
			shown && !text.startsWith(shown)
				? [
						{ type: "retract" as const, ids: [block.id] },
						this.delta(block, text),
					]
				: this.upTo(block, text);
		return block.kind === "reasoning"
			? [
					...events,
					{ type: "reasoning-end", id: block.id, durationSeconds: seconds },
				]
			: events;
	}

	/** Words of a call that started over. */
	gone(ids: readonly string[]): ApiAgentEvent[] {
		for (const id of ids) this.written.delete(id);
		const shown = ids.filter((id) => this.shown(id) !== undefined);
		return shown.length ? [{ type: "retract", ids: shown }] : [];
	}

	private masked(text: string, goesOn: boolean) {
		return maskSecretWindow({ text }, secretTextForms(this.secrets()), {
			goesOn,
		}).text;
	}

	private delta(
		block: { readonly id: string; readonly kind: ClaudeWordsKind },
		text: string,
	): ApiAgentEvent {
		return {
			type: block.kind === "text" ? "text-delta" : "reasoning-delta",
			id: block.id,
			text,
		};
	}

	private upTo(
		block: { readonly id: string; readonly kind: ClaudeWordsKind },
		text: string,
	): ApiAgentEvent[] {
		const shown = this.shown(block.id) ?? "";
		// Nothing is shown until there is something to read.
		if (!text.trim() || text.length <= shown.length || !text.startsWith(shown))
			return [];
		return [this.delta(block, text.slice(shown.length))];
	}
}
