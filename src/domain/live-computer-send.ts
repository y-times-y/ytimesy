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
 * Why a message in a project that lives on a computer cannot start a chat
 * there from this composer. The names are what diagnostics records, so a
 * person's refusal tells us its cause without their having to reproduce it.
 */
export type FolderSendCause =
	| "FolderSendRemoteOffError"
	| "FolderSendOfflineError"
	| "FolderSendNoComputerError"
	| "FolderSendNoModelsError"
	| "FolderSendCloudModelError";

export function folderSendCause(input: {
	/** The computer choice's own note ("offline", "remote starts off"). */
	readonly note: string | undefined;
	/** The composer found the computer to send to. */
	readonly computer: boolean;
	/** Local models that computer lists. */
	readonly models: number;
}): FolderSendCause {
	if (input.note === "remote starts off") return "FolderSendRemoteOffError";
	if (input.note === "offline") return "FolderSendOfflineError";
	if (!input.computer) return "FolderSendNoComputerError";
	return input.models === 0
		? "FolderSendNoModelsError"
		: "FolderSendCloudModelError";
}

const FOLDER_SEND_LINES: Record<FolderSendCause, string> = {
	FolderSendRemoteOffError:
		"New chats from other devices are off on this computer. Turn them on in the app's Settings.",
	FolderSendOfflineError:
		"This project's computer is off. Turn it on to start a chat there.",
	FolderSendNoComputerError:
		"This project's computer isn't ready yet. Try again, or restart ytimesy.",
	FolderSendNoModelsError:
		"No local model is ready on this computer. Add one in Settings.",
	FolderSendCloudModelError:
		"This project is a folder on this computer. Pick a model that runs here.",
};

export function folderProjectSendRefusal(cause: FolderSendCause): string {
	return FOLDER_SEND_LINES[cause];
}
