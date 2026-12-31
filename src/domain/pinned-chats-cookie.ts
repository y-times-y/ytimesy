/**
 * The pinned threads of this browser, for the server: it then sends only the
 * settled threads the first paint shows (the pinned ones), not every hidden
 * one. The choice itself lives in localStorage (SIDEBAR_PINNED_CHATS_KEY).
 * Ids are shortened: a clash only sends one hidden row more.
 */
export const PINNED_CHATS_COOKIE = "ytimesy-pins";

const SHORT = 8;
/** Past this the cookie says nothing, and every row is sent. */
const KEPT = 40;
const ID = /^[\w-]{1,8}$/;

/** Null: this browser has not said, so any thread may be pinned. */
export type SavedPins = readonly string[] | null;

export function savedPinsFromCookies(
	header: string | null | undefined,
): SavedPins {
	const raw = header
		?.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${PINNED_CHATS_COOKIE}=`))
		?.slice(PINNED_CHATS_COOKIE.length + 1);
	// "none", not an empty value: some proxies drop an empty cookie.
	if (!raw) return null;
	if (raw === "none") return [];
	const ids = raw.split("!");
	return ids.length <= KEPT && ids.every((id) => ID.test(id)) ? ids : null;
}

export function savedPinsCookie(pinnedChatIds: readonly string[]): string {
	const ids = [...new Set(pinnedChatIds.map((id) => id.slice(0, SHORT)))];
	const tail = "; path=/; samesite=lax; max-age=";
	if (ids.length > KEPT || !ids.every((id) => ID.test(id)))
		return `${PINNED_CHATS_COOKIE}=${tail}0`;
	return `${PINNED_CHATS_COOKIE}=${ids.join("!") || "none"}${tail}31536000`;
}

export function mayBePinned(pins: SavedPins, chatId: string): boolean {
	return pins === null || pins.includes(chatId.slice(0, SHORT));
}
