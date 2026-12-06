/**
 * Local-first chats, phase 3 (docs/design/local-first-chats.md, section 3.3):
 * where a chat's content lives. `device`: only on the computer that runs it;
 * the server keeps a metadata record with a neutral label (no title, folder
 * name or path), opaque folder ids and no message content. `account`: as
 * before (every chat that exists today, and every cloud chat).
 */
export type ContentHome = "account" | "device";

export const NEUTRAL_LABEL_PREFIX = "Chat on ";

/** What the server shows for a chat whose content stays on a computer: the computer's name, never the chat's title. */
export function neutralChatLabel(deviceName: string | null | undefined) {
	const name = (deviceName ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
	return `${NEUTRAL_LABEL_PREFIX}${name || "this computer"}`;
}

export function isNeutralChatLabel(title: string) {
	return title === "New session" || title.startsWith(NEUTRAL_LABEL_PREFIX);
}

/** The prefix of a folder id the server holds instead of a path. */
export const OPAQUE_FOLDER_PREFIX = "folder:";

/**
 * A folder as the server knows it: `folder:` and 96 bits of a keyed hash the
 * computer makes of the path with a key that never leaves it (the local
 * store's content key), so the server can neither read nor guess the path.
 */
export function isOpaqueFolderId(value: string | null | undefined) {
	return typeof value === "string" && /^folder:[0-9a-f]{24}$/.test(value);
}

/** The placeholder a content-free registration carries where the message would be: the server never sees the text. */
export const CONTENT_FREE_TEXT = "(message kept on this computer)";

/** Why a send that would store the message on the server is refused for a chat whose content stays on its computer. */
export const DEVICE_CONTENT_HOME_REFUSAL =
	"This chat's messages stay on its computer. Send from that computer.";

/**
 * Whether a key pasted into a message may be saved as a project secret on the
 * server. A chat whose content stays on its computer takes no message through
 * the server (the send is refused), so a key in that message must not be left
 * behind in the project's secrets either.
 */
export function savesPastedSecretsFor(
	contentHome: ContentHome | null | undefined,
) {
	return contentHome !== "device";
}
