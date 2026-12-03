import { INTERNAL_EVENT_PREFIX } from "./child-task-activity";

/**
 * The page diet in TypeScript: an item as a page read carries it, the same
 * cuts the server makes in SQL (`pageItemSql` in
 * server/adapters/transcript-page-sql.ts), for a page read from the local
 * chat store on the computer (docs/design/local-first-chats.md, phase 2). The
 * two must agree; src/server/adapters/page-item-diet-parity.test.ts runs both
 * over the same items. Lengths are UTF-16 units here, characters in SQL (the
 * two differ only for text beyond the basic plane).
 */

/** A tool call's text above this many characters is cut for a page read (head and tail kept). */
export const PAGE_TEXT_CAP = 2048;

/** Tools whose output and input are structured records the cards parse whole. */
const WHOLE_TOOLS = new Set(["run_code", "agent", "agent_send"]);
/** Input fields the collapsed card reads whole. */
const WHOLE_INPUT_KEYS = new Set([
	"content",
	"new_string",
	"old_string",
	"newText",
	"oldText",
	"command",
	"cmd",
	"code",
	"diff",
	"patch",
]);

const encoder = new TextEncoder();

function capped(text: string) {
	const half = PAGE_TEXT_CAP / 2;
	// Byte for byte what the SQL builds: its second separator is a plain (non-E)
	// string, so the backslash and the n stay as two characters there.
	return `${text.slice(0, half)}\n… [${text.length - PAGE_TEXT_CAP} characters omitted; open the card for all of it] …\\n${text.slice(text.length - half)}`;
}

/** Postgres `jsonb ->> 'key'`: the string as is, other values as JSON text, null for missing or null. */
function textOf(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	return typeof value === "string" ? value : JSON.stringify(value);
}

function parseObject(text: string): Record<string, unknown> | null | "scalar" {
	try {
		const parsed = JSON.parse(text) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
			return parsed as Record<string, unknown>;
		return "scalar";
	} catch {
		return null;
	}
}

function cutOutput(raw: unknown): string | null {
	const text = textOf(raw);
	if (text === null || text.length <= PAGE_TEXT_CAP) return null;
	const parsed = parseObject(text);
	if (parsed === null) return capped(text);
	if (parsed === "scalar") return null;
	const output = parsed.output;
	if (typeof output !== "string" || output.length <= PAGE_TEXT_CAP) return null;
	return JSON.stringify({ ...parsed, output: capped(output) });
}

function cutInput(raw: unknown): string | null {
	const text = textOf(raw);
	if (text === null || text.length <= PAGE_TEXT_CAP) return null;
	const parsed = parseObject(text);
	if (parsed === null || parsed === "scalar") return null;
	let cut = false;
	const next: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (
			typeof value === "string" &&
			!WHOLE_INPUT_KEYS.has(key) &&
			value.length > PAGE_TEXT_CAP
		) {
			next[key] = capped(value);
			cut = true;
		} else next[key] = value;
	}
	return cut ? JSON.stringify(next) : null;
}

/** The item as a page carries it; the whole item is one read away (`detailSession` names the chat). */
export function pageItem<Item extends { readonly kind: string }>(
	item: Item,
	chatId: string,
): Item {
	const record = item as unknown as Record<string, unknown>;
	if (item.kind === "canvas" && typeof record.html === "string")
		return {
			...record,
			html: null,
			htmlOmitted: true,
			detailSession: chatId,
		} as unknown as Item;
	if (
		item.kind === "userMessage" &&
		typeof record.text === "string" &&
		record.text.startsWith(INTERNAL_EVENT_PREFIX) &&
		record.text.length > 64
	)
		return { ...record, text: record.text.slice(0, 64) } as unknown as Item;
	if (
		item.kind === "dynamicToolCall" &&
		!WHOLE_TOOLS.has(String(record.tool)) &&
		encoder.encode(JSON.stringify(item)).byteLength > PAGE_TEXT_CAP
	) {
		const output = cutOutput(record.output);
		const input = cutInput(record.input);
		if (output === null && input === null) return item;
		return {
			...record,
			...(output !== null ? { output } : {}),
			...(input !== null ? { input } : {}),
			truncated: true,
			detailSession: chatId,
		} as unknown as Item;
	}
	return item;
}
