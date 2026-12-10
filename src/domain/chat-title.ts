/** The longest title a person may give a chat. */
export const CHAT_TITLE_MAX = 120;

/**
 * A title the person typed, as it is kept: one line, spaces folded, capped.
 * Null for anything that is not text or is empty (the old title stays).
 */
export function normalizeChatTitle(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const line = value.replace(/\s+/g, " ").trim();
	if (!line) return null;
	return line.length > CHAT_TITLE_MAX
		? `${line.slice(0, CHAT_TITLE_MAX - 1)}…`
		: line;
}
