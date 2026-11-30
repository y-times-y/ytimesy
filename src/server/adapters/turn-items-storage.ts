import { startsTurn } from "#/domain/child-task-activity";
import { jsonbText } from "#/domain/jsonb";
import type { SessionItem } from "#/domain/session-item";

/**
 * Where a durable-object turn's items live. The chat's `agent_session.items`
 * is the only copy of the history; the turn row keeps `{"from": <id>}`, the
 * first item of its own turn (its user message). Older rows hold the full
 * items array and are still read and written as before, so a turn started
 * by the previous deploy finishes in its own shape.
 */
export function lastUserMessageIndex(items: readonly SessionItem[]) {
	let index = items.length - 1;
	while (index >= 0 && items[index].kind !== "userMessage") index--;
	return index;
}

export function newTurnItemsColumn(
	items: readonly SessionItem[],
): string | null {
	for (let index = items.length - 1; index >= 0; index--)
		if (startsTurn(items[index]))
			return JSON.stringify({ from: items[index].id });
	return null;
}

/** A turn row's items as an array of this turn's items, in either shape. */
export function turnRowItems(raw: unknown, sessionItems: unknown): unknown {
	return Array.isArray(raw) || raw === null || raw === undefined
		? raw
		: sessionItems;
}

export type ItemsWrite = {
	/** `set` expression for api_turn.items. */
	apiTurn: string;
	/** `set` expression for agent_session.items. */
	session: string;
	/** Value of the parameter at `itemsParam`. */
	itemsText: string;
	/** Parameters after `itemsParam`, in order. */
	extra: string[];
	/** Serialized bytes sent for the items. */
	bytes: number;
	/** The whole chat went out although the turn row has the new shape: an earlier item changed in memory. */
	rewroteHistory?: boolean;
};

const warnedRewrite = new WeakSet<object>();

/**
 * After a write that sent the whole history, the saved history is `items`:
 * the turn's baseline moves there, so the next write sends only the turn's
 * own items again. Without this, one earlier item changed in memory (a
 * background card closing, say) made every later write of the turn resend
 * the whole chat: megabytes serialized and sent about every second.
 */
export function rebaseAfterWrite(
	turn: { items: SessionItem[] },
	items: readonly SessionItem[],
	write: ItemsWrite,
) {
	if (!write.rewroteHistory) return;
	if (!warnedRewrite.has(turn)) {
		warnedRewrite.add(turn);
		console.warn("Turn rewrote the whole chat history once.", {
			items: items.length,
			bytes: write.bytes,
		});
	}
	turn.items = items as SessionItem[];
}

/**
 * One turn write's items. A turn in the new shape sends only its own items
 * and the database keeps the chat's earlier ones in place (appending in SQL);
 * when an earlier item changed in memory, or the turn's first item is gone,
 * the full list is sent instead. A legacy turn writes the full list to both.
 */
export function planItemsWrite(
	turn: { items: readonly SessionItem[]; items_from?: string },
	items: readonly SessionItem[],
	itemsParam: number,
	sessionColumn: string,
	/** Where the statement binds `extra`: the position after its last other parameter. */
	extraParam = itemsParam + 1,
): ItemsWrite {
	const param = `$${itemsParam}`;
	const full = () => {
		const itemsText = jsonbText(items);
		return { itemsText, bytes: itemsText.length };
	};
	const from = turn.items_from;
	if (from === undefined)
		return {
			apiTurn: param,
			session: param,
			extra: [],
			...full(),
		};
	const start = items.findIndex((item) => item.id === from);
	let unchanged = start >= 0;
	for (let index = 0; unchanged && index < start; index++)
		unchanged = turn.items[index] === items[index];
	if (!unchanged)
		return {
			apiTurn: "items",
			session: param,
			extra: [],
			rewroteHistory: true,
			...full(),
		};
	const fromParam = `$${extraParam}`;
	const itemsText = jsonbText(items.slice(start));
	return {
		apiTurn: "items",
		session: `(select coalesce(jsonb_agg(e order by o),'[]'::jsonb) from jsonb_array_elements(${sessionColumn}) with ordinality x(e,o)
		 where o < coalesce((select y.o from jsonb_array_elements(${sessionColumn}) with ordinality y(e,o) where y.e->>'id'=${fromParam}),jsonb_array_length(${sessionColumn})+1)) || ${param}::jsonb`,
		itemsText,
		extra: [from],
		bytes: itemsText.length,
	};
}

/**
 * The tail machinery's mode (supabase/migrations/20261129240000_* and
 * 20261130010000_*, which must be applied first):
 *  - "off" (unset, today): nothing reads or writes a tail.
 *  - "chats" (YTIMESY_TRANSCRIPT_TAIL=1): every reader and whole-array writer
 *    understands a tail (reads agent_session_effective_items, clears the tail
 *    in the statement that rewrites the array), and a running turn writes its
 *    tail only for a chat whose items_tail_enabled is true (read once per turn,
 *    so a chat's statements never assign the big column when its switch is on).
 *  - "all" (YTIMESY_TRANSCRIPT_TAIL=all): every chat's turn writes a tail.
 */
export type TranscriptTailMode = "off" | "chats" | "all";

export function transcriptTailMode(
	env: Record<string, string | undefined> = process.env,
): TranscriptTailMode {
	if (env.YTIMESY_TRANSCRIPT_TAIL === "all") return "all";
	return env.YTIMESY_TRANSCRIPT_TAIL === "1" ? "chats" : "off";
}

/** Whether readers and whole-array writers must understand a tail. */
export function transcriptTailEnabled(
	env: Record<string, string | undefined> = process.env,
) {
	return transcriptTailMode(env) !== "off";
}

/**
 * The tail write of a turn in the new shape: its own items (the part of the
 * chat from its first item) as the tail, the first item's id as its start.
 * Null when the whole chat must be sent instead (a legacy turn, or an earlier
 * item changed in memory): those writes keep the column.
 */
export function planTailWrite(
	write: ItemsWrite,
): { items: string; from: string } | null {
	if (write.rewroteHistory || write.extra.length !== 1) return null;
	return { items: write.itemsText, from: write.extra[0] };
}
