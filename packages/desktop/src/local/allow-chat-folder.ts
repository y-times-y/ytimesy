import fs from "node:fs";
import {
	type ChatFolderCheck,
	type ChatFolderProblem,
	checkChatFolder,
} from "./chat-folder.ts";
import {
	type EnsureFolderResult,
	ensureChatFolder,
} from "./ensure-chat-folder.ts";

export type AllowChatFolderResult =
	| { readonly ok: true; readonly folder: string }
	| {
			readonly ok: false;
			readonly reason: ChatFolderProblem;
			readonly message: string;
	  };

type ListedChat = {
	readonly id: string;
	readonly folder?: string;
	readonly imported?: unknown;
};

/**
 * The first message of a chat continued from a coding session allows that
 * session's folder. The folder comes from the app's own chat store by chat
 * id (a page never names a path here), only for a chat the bulk import made,
 * and only when it is still there, can be opened, and is not home, a drive
 * root or a system folder. Nothing is allowed at import time.
 *
 * `withoutFiles` allows the app's own empty folder instead: the chat then
 * works with no one's files.
 */
export async function allowChatFolder(input: {
	readonly chatId: string;
	readonly withoutFiles: boolean;
	readonly listChats: () => Promise<unknown>;
	/** Adds the folder to this computer's allowed list; returns it as stored. */
	readonly addFolder: (folder: string) => string;
	readonly scratchRoot: string;
	readonly makeDirectory?: (directory: string) => void;
	readonly check?: (folder: string) => ChatFolderCheck;
	/** Makes a missing folder when that is safe (ensure-chat-folder.ts). */
	readonly ensure?: (folder: string) => EnsureFolderResult;
	/** The system permission probe (folderAccessNotice): a notice means it cannot be opened yet. */
	readonly access: (
		folder: string,
	) => Promise<{ readonly message: string } | null | undefined>;
}): Promise<AllowChatFolderResult> {
	const listed = (await input.listChats()) as {
		available?: boolean;
		chats?: readonly ListedChat[];
	} | null;
	const entry = listed?.available
		? listed.chats?.find((chat) => chat.id === input.chatId)
		: undefined;
	if (!entry?.imported)
		return {
			ok: false,
			reason: "missing",
			message: "This chat has no folder.",
		};
	if (input.withoutFiles) {
		(input.makeDirectory ?? ((dir) => fs.mkdirSync(dir, { recursive: true })))(
			input.scratchRoot,
		);
		return { ok: true, folder: input.addFolder(input.scratchRoot) };
	}
	if (!entry.folder)
		return {
			ok: false,
			reason: "missing",
			message: "This chat has no folder.",
		};
	const check = input.check ?? checkChatFolder;
	let checked = check(entry.folder);
	// A folder that is gone is made by this first message, where that is safe.
	if (!checked.ok && checked.reason === "missing") {
		const made = (input.ensure ?? ensureChatFolder)(entry.folder);
		if (!made.ok)
			return { ok: false, reason: "missing", message: made.message };
		checked = check(made.folder);
	}
	if (!checked.ok) return checked;
	const notice = await input.access(checked.folder);
	if (notice)
		return { ok: false, reason: "unreadable", message: notice.message };
	return { ok: true, folder: input.addFolder(checked.folder) };
}
