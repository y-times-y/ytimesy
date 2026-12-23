/**
 * THE RULE: while this computer's own store says a turn of a chat is running,
 * nothing from elsewhere (the server, an older read, the browser's copy, the
 * hub, the live stream) may end it on the page. Only three things can: the
 * store's own end, a Stop, or the computer being gone.
 *
 * This is the store's latest word per chat, told by every read of it and by
 * the runner's events, before the view that came with it is judged: an end the
 * store says is therefore never held back. Each word is numbered by when it
 * was asked for, so a list read begun before a turn ended cannot say it runs.
 *
 * It never leaves a chat on Working: a store that does not answer clears every
 * word, a chat that moved or left the list has none, one nobody repeated for
 * COMPUTER_WORD_MS lapses, and a browser has none at all.
 */

/** The app reads its store's list every 5 s: a word this old means the computer stopped answering. */
export const COMPUTER_WORD_MS = 30_000;

export type ComputerTurn = "running" | "ended";

export function createComputerTurns(now: () => number = Date.now) {
	let asked = 0;
	const words = new Map<
		string,
		{ turn: ComputerTurn; asked: number; heardAt: number }
	>();

	function heard(chatId: string, turn: ComputerTurn, at = ++asked) {
		const held = words.get(chatId);
		if (held && held.asked > at) return;
		words.set(chatId, { turn, asked: at, heardAt: now() });
	}

	return {
		/** A read of the store begins: its number, given back with what it says. */
		ask: () => ++asked,
		/** The store (a read asked at `at`) or its runner (an event, now) says how the chat's turn stands. */
		heard,
		/** The store's whole list, asked at `at`: a chat it does not hold has no word. */
		listed(chats: ReadonlyMap<string, ComputerTurn>, at: number) {
			for (const [id, word] of words)
				if (!chats.has(id) && word.asked < at) words.delete(id);
			for (const [id, turn] of chats) heard(id, turn, at);
		},
		/** The chat is not this computer's any more. */
		forget: (chatId: string) => void words.delete(chatId),
		/** The computer does not answer: what it ran is not running. */
		gone: () => words.clear(),
		of(chatId: string | null | undefined): ComputerTurn | undefined {
			const word = chatId ? words.get(chatId) : undefined;
			return word && now() - word.heardAt <= COMPUTER_WORD_MS
				? word.turn
				: undefined;
		},
	};
}

export type ComputerTurns = ReturnType<typeof createComputerTurns>;
