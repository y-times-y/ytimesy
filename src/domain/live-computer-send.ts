/**
 * What a browser may send to a local-only user's computer (docs/design/local-only-chats.md,
 * phase 3): text only in this cut. A file or an image is refused when it is
 * attached, in one line, instead of failing when the message is sent.
 */
export const TEXT_ONLY_LINE =
	"Files and images can't be sent to a chat on your computer from the browser yet. Text only.";

/** The line to show when files are attached for a send that goes to a computer through the relay, else null. */
export function computerAttachmentRefusal(input: {
	/** The desktop app reads and writes its own store: it takes files. */
	readonly desktopApp: boolean;
	/** This composer's chat is on, or a new chat here goes to, a computer the browser lists live. */
	readonly toLiveComputer: boolean;
}): string | null {
	return !input.desktopApp && input.toLiveComputer ? TEXT_ONLY_LINE : null;
}
