import fs from "node:fs";
import {
	type ChatFolderCheck,
	type ChatFolderProblem,
	checkChatFolder,
} from "./chat-folder.ts";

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
	const checked = (input.check ?? checkChatFolder)(entry.folder);
	if (!checked.ok) return checked;
	const notice = await input.access(checked.folder);
	if (notice)
		return { ok: false, reason: "unreadable", message: notice.message };
	return { ok: true, folder: input.addFolder(checked.folder) };
}
