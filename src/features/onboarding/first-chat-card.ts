/**
 * The "ask for changes" card belongs to the first chat after the first hello
 * (first-hello.tsx), and to no other. Kept in this browser: `waiting` from the
 * hello until a chat takes it, then that chat's id, until it is closed.
 */
const KEY = "ytimesy.first-chat-card";
const WAITING = "waiting";
const CLOSED = "closed";

type CardStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): CardStorage | null {
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

function read(storage: CardStorage | null) {
	try {
		return storage?.getItem(KEY) ?? null;
	} catch {
		return null;
	}
}
function write(storage: CardStorage | null, value: string) {
	try {
		storage?.setItem(KEY, value);
	} catch {
		// The card is a nicety: without storage it does not show.
	}
}

export function rememberFirstHello(storage = browserStorage()) {
	if (read(storage) === null) write(storage, WAITING);
}

/** Whether this chat holds the card; the first chat asked after the hello takes it. */
export function takesFirstChatCard(
	chatId: string,
	storage = browserStorage(),
): boolean {
	const held = read(storage);
	if (held === WAITING) {
		write(storage, chatId);
		return true;
	}
	return held === chatId;
}

export function closeFirstChatCard(storage = browserStorage()) {
	write(storage, CLOSED);
}
