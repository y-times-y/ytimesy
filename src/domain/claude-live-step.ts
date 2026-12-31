import { SessionItemId } from "./ids";
import type { LiveStep, RetryReason } from "./live-step";
import type { SessionItem } from "./session-item";

type Printed = Record<string, unknown> & {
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
 * Why Claude Code asks the model again (its `api_retry` line; Agent SDK
 * 0.3.296, SDKAPIRetryMessage): `error_status` is null when no response came,
 * with `no_response` when it only gave up waiting. Null when neither the
 * connection nor the load is the cause (a refused login, a spent plan).
 */
export function claudeRetryReason(
	line: Readonly<Record<string, unknown>>,
): RetryReason | null {
	const status = line.error_status;
	if (status === null) return line.no_response ? "no-answer" : "connection";
	if (typeof status !== "number" || line.usage_limit) return null;
	return status === 429 || status >= 500 ? "busy" : null;
}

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
			if (
				!/"(stream_event|assistant|result|requesting|api_retry|init)"/.test(
					line,
				)
			)
				return items;
			let printed: Printed;
			try {
				printed = JSON.parse(line);
			} catch {
				return items;
			}
			if (printed.parent_tool_use_id) return items;
			if (printed.type === "system") {
				// Every server has answered, or was given up on.
				if (printed.subtype === "init")
					return step?.doing === "connecting" ? set(items, null) : items;
				if (printed.subtype === "api_retry") {
					const why = claudeRetryReason(printed);
					return why
						? set(items, { doing: "retrying", why, startedAt: clock() })
						: items;
				}
				// The request that follows a retry says nothing new yet.
				return printed.subtype === "status" &&
					printed.status === "requesting" &&
					step?.doing !== "retrying"
					? thinking(items)
					: items;
			}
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
			// The model answers again.
			if (step?.doing === "retrying" && event?.type === "message_start")
				return thinking(items);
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
			if (typeof json !== "string" || !step?.lines) return items;
			let breaks = 0;
			for (const letter of json) {
				if (escaped && letter === "n") breaks++;
				escaped = !escaped && letter === "\\";
			}
			return breaks
				? set(items, { ...step, lines: (step.lines ?? 1) + breaks })
				: items;
		},
		/** What Claude Code says it still connects to, before it asks the model anything. */
		connecting(
			items: readonly SessionItem[],
			servers: readonly string[],
		): readonly SessionItem[] {
			if (step && step.doing !== "connecting") return items;
			if (!servers.length) return set(items, null);
			return step?.servers?.join() === servers.join()
				? items
				: set(items, {
						doing: "connecting",
						servers,
						startedAt: step?.startedAt ?? clock(),
					});
		},
		/** Whether the model is being waited for and nothing explains the wait. */
		waiting: () => step?.doing === "thinking" || step?.why === "unreachable",
		/** Measured: this computer cannot reach the provider, or can again. */
		unreachable(
			items: readonly SessionItem[],
			gone: boolean,
		): readonly SessionItem[] {
			if (!step || step.doing === (gone ? "retrying" : "thinking"))
				return items;
			const { startedAt } = step;
			if (gone)
				return step.doing === "thinking"
					? set(items, { doing: "retrying", why: "unreachable", startedAt })
					: items;
			return step.why === "unreachable"
				? set(items, { doing: "thinking", startedAt })
				: items;
		},
		/** The turn ends, or a message sent meanwhile is read. */
		clear: (items: readonly SessionItem[]) => set(items, null),
	};
}
