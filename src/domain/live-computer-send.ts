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

/**
 * Whether a message in this project must run on the project's computer: a
 * folder project has no cloud. A chat that moved to the cloud is no longer in
 * the folder, although the page still has the folder project open until the
 * next message takes it to the chat's new project.
 */
export function folderProjectNeedsComputer(input: {
	readonly folderProject: boolean;
	/** The open chat moved to the cloud from this page. */
	readonly chatMoved: boolean;
	/** A model of a computer that is there is chosen. */
	readonly onComputer: boolean;
}): boolean {
	return input.folderProject && !input.chatMoved && !input.onComputer;
}

/**
 * That folder is on this very computer, where no model works yet: the person
 * needs this computer's sign-in, not "choose this computer" (it cannot be
 * chosen without a model) and not a cloud plan (it cannot run a folder).
 */
export function folderNeedsSignInHere(input: {
	/** folderProjectNeedsComputer's answer. */
	readonly needsComputer: boolean;
	/** The app's own state; null in a browser. */
	readonly here: {
		readonly paired: boolean;
		readonly deviceId?: string | null;
		readonly providers: readonly string[];
	} | null;
	/** The computer the project's folder is on, when known. */
	readonly projectDeviceId: string | null;
}): boolean {
	const { here, projectDeviceId } = input;
	if (!here?.paired || !input.needsComputer) return false;
	return (
		here.providers.length === 0 &&
		(projectDeviceId === null || projectDeviceId === here.deviceId)
	);
}

/**
 * Why a message in a project that lives on a computer cannot start a chat
 * there from this composer, in one line: its computer is closed to new chats
 * from other devices (the person turns that on in the app there, not here),
 * or off; else the computer is simply not the place chosen.
 */
export function folderProjectSendRefusal(
	choice: { readonly note?: string } | undefined,
): string {
	if (choice?.note === "remote starts off")
		return "New chats from other devices are off on this computer. Turn them on in the app's Settings.";
	if (choice?.note === "offline")
		return "This project's computer is off. Turn it on to start a chat there.";
	return "This project is a folder on this computer. Choose this computer to chat.";
}
