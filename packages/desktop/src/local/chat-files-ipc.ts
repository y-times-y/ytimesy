import type { IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "../channels.ts";
import {
	chatFileToOpen,
	listChatFiles,
	readChatChanges,
	readChatFile,
	readChatImage,
	writeChatFile,
} from "./chat-files.ts";

/**
 * The Files tab's calls for a chat on this computer: list, read, save, and
 * the worktree's uncommitted changes (for Diffs).
 * Each is answered only for the app's own page (`fromApp` throws for any
 * other sender), and the page names only a picked folder, the chat and a
 * repo-relative path: the worktree directory is worked out in chat-files.ts.
 * An image may also be named by its full path (readChatImage says where).
 */
export function registerChatFilesIpc(input: {
	ipc: {
		handle: (
			channel: string,
			listener: (event: IpcMainInvokeEvent, value: unknown) => unknown,
		) => void;
	};
	fromApp: (event: IpcMainInvokeEvent) => void;
	allows: (folder: string) => boolean;
	/** Electron's shell: openPath answers why it could not, or "". */
	shell: {
		openPath: (file: string) => Promise<string>;
		showItemInFolder: (file: string) => void;
	};
	/**
	 * The picked folder a chat's recorded folder stands for (another spelling,
	 * or the folder the person chose in its place): the work is done there, never
	 * on the string the page sent.
	 */
	allowedFolder?: (folder: string) => string | null;
}) {
	const { ipc, fromApp, allows } = input;
	const object = (value: unknown) => {
		const fields = (value && typeof value === "object" ? value : {}) as Record<
			string,
			unknown
		>;
		const named = fields.folder;
		const allowed =
			typeof named === "string" ? input.allowedFolder?.(named) : null;
		return allowed ? { ...fields, folder: allowed } : fields;
	};
	ipc.handle(CHANNELS.localListChatFiles, (event, value) => {
		fromApp(event);
		const { folder, sessionId } = object(value);
		return listChatFiles(folder, sessionId, allows);
	});
	ipc.handle(CHANNELS.localReadChatFile, (event, value) => {
		fromApp(event);
		const { folder, sessionId, relativePath } = object(value);
		return readChatFile(folder, sessionId, relativePath, allows);
	});
	ipc.handle(CHANNELS.localReadChatImage, (event, value) => {
		fromApp(event);
		const { folder, sessionId, imagePath } = object(value);
		return readChatImage(folder, sessionId, imagePath, allows);
	});
	ipc.handle(CHANNELS.localOpenChatFile, async (event, value) => {
		fromApp(event);
		const { folder, sessionId, filePath } = object(value);
		const file = await chatFileToOpen(folder, sessionId, filePath, allows);
		if (!file.media) return input.shell.showItemInFolder(file.path);
		if (await input.shell.openPath(file.path))
			throw new Error("Could not open that file.");
	});
	ipc.handle(CHANNELS.localReadChatChanges, (event, value) => {
		fromApp(event);
		const { folder, sessionId } = object(value);
		return readChatChanges(folder, sessionId, allows);
	});
	ipc.handle(CHANNELS.localWriteChatFile, (event, value) => {
		fromApp(event);
		const { folder, sessionId, relativePath, text, base } = object(value);
		return writeChatFile(folder, sessionId, relativePath, text, base, allows);
	});
}
