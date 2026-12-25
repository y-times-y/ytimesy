/**
 * A message sent before the account could run it (no repository or no plan
 * yet). It stays in the box; once what was missing is there it goes by
 * itself, once. Kept for the tab, because connecting GitHub or a plan loads
 * the page again.
 */
export type WaitingMessage = { readonly text: string; readonly at: number };

const KEY = "ytimesy.send-when-ready";
/** Longer than any sign-in takes; an older one is only a draft. */
const KEEP_MS = 30 * 60_000;

type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function keepWaitingMessage(
	storage: TabStorage,
	message: WaitingMessage,
) {
	try {
		storage.setItem(KEY, JSON.stringify(message));
	} catch {
		// No storage: the text is still in the box to send by hand.
	}
}

export function dropWaitingMessage(storage: TabStorage) {
	try {
		storage.removeItem(KEY);
	} catch {
		// Nothing was kept.
	}
}

export function readWaitingMessage(
	storage: TabStorage,
	now: number,
): WaitingMessage | null {
	try {
		const value: unknown = JSON.parse(storage.getItem(KEY) ?? "null");
		if (typeof value !== "object" || value === null) return null;
		const { text, at } = value as Record<string, unknown>;
		if (typeof text !== "string" || typeof at !== "number") return null;
		return text && now - at < KEEP_MS && at <= now ? { text, at } : null;
	} catch {
		return null;
	}
}

/** wait: still blocked. send: go now. drop: the person changed the text, so it is theirs to send. */
export function waitingMessageStep(input: {
	readonly waiting: WaitingMessage | null;
	readonly draft: string;
	readonly blocked: boolean;
}): "none" | "wait" | "send" | "drop" {
	if (!input.waiting) return "none";
	if (input.blocked) return "wait";
	return input.draft.trim() === input.waiting.text.trim() ? "send" : "drop";
}
