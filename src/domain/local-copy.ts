/**
 * The one line about what a local chat can do, shown with the first "Turn on
 * this computer" step and in the footer of "Start a chat on this computer"
 * (security review M3). Short on purpose: the detail is in the tooltip.
 */
export const LOCAL_CHAT_WARNING =
	"Local chats can run commands in your project folder.";

export const LOCAL_CHAT_WARNING_TOOLTIP =
	"Only run chats you trust. ytimesy asks before pushing and before sending your sessions anywhere.";

/**
 * Where this computer's chat history lives, per mode (Settings > This
 * computer): "account" is the default (the transcript is saved in the
 * account); "device" is local-first (a new chat started in the app keeps its
 * messages and files on the computer). Short line, detail in a tooltip. Never
 * "the server never sees it": messages sent from another device pass through
 * ytimesy (docs/desktop-known-limitations.md).
 */
export function localHistoryCopy(contentHome: "account" | "device") {
	return contentHome === "device"
		? {
				line: "New chats here are saved on this computer.",
				detail:
					"Chats you start in this app keep their messages and files on this computer, not in your account. Messages you send from another device pass through ytimesy on the way, and a chat already in your account stays there.",
			}
		: {
				line: "Your history stays in your account.",
				detail:
					"Chats on this computer are saved in your account's history, so you can open them from your other devices.",
			};
}
