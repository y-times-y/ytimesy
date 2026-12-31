import { queryOptions } from "@tanstack/react-query";
import { desktopBridge } from "#/domain/desktop-bridge";
import { desktopErrorMessage } from "#/domain/desktop-errors";
import type { WorkspaceFilePreview } from "#/domain/file-preview";
import type { FileChangeEntry } from "#/domain/session-item";
import type {
	WorkspaceExplorerListing,
	WorkspaceSourceFile,
} from "#/domain/workspace-explorer";

/** A chat that runs on this computer: its worktree is read through the desktop app. */
export type LocalChatFiles = {
	readonly folder: string;
	readonly sessionId: string;
};

/** Whether this app can save a file of the worktree (an older app shows it read-only). */
export function canEditLocalFiles() {
	return Boolean(desktopBridge()?.local?.writeChatFile);
}

/** What a save started from: the version it read, or "keep mine" over a changed file. */
export type LocalSaveBase = { version: string } | { overwrite: true };
export type LocalSaveResult =
	| { saved: true; version: string }
	| { conflict: true; version: string };

/** The app's own words, without Electron's "Error invoking remote method" wrapper. */
function bridgeReason(error: unknown, fallback = "Could not save that file.") {
	return new Error(desktopErrorMessage(error, fallback));
}

/** Whether this app can open a file of the worktree (an older app cannot). */
export function canOpenLocalFiles() {
	return Boolean(desktopBridge()?.local?.openChatFile);
}

/** Opens a worktree file outside the page: media in its own app, anything else in its folder. */
export async function openLocalFile(local: LocalChatFiles, path: string) {
	try {
		await desktopBridge()?.local?.openChatFile?.(
			local.folder,
			local.sessionId,
			path,
		);
	} catch (error) {
		throw bridgeReason(error, "Could not open that file.");
	}
}

/** Saves the page's text over a worktree file, on this computer only; nothing goes to the server. */
export async function saveLocalFile(
	local: LocalChatFiles,
	path: string,
	text: string,
	base: LocalSaveBase,
): Promise<LocalSaveResult> {
	const write = desktopBridge()?.local?.writeChatFile;
	if (!write) throw new Error("Update the ytimesy app to save files.");
	try {
		return await write(local.folder, local.sessionId, path, text, base);
	} catch (error) {
		throw bridgeReason(error);
	}
}

/** The worktree's uncommitted changes (a saved edit), read from this computer; none from an older app. */
export function localChangesQuery(local: LocalChatFiles) {
	return queryOptions({
		queryKey: ["local-chat-changes", local.folder, local.sessionId],
		queryFn: async (): Promise<readonly FileChangeEntry[]> => {
			const read = desktopBridge()?.local?.readChatChanges;
			return read ? await read(local.folder, local.sessionId) : [];
		},
		staleTime: 0,
		retry: false,
	});
}

function localBridge() {
	const local = desktopBridge()?.local;
	if (!local?.listChatFiles || !local.readChatFile)
		throw new Error("Update the ytimesy app to browse this chat's files.");
	return { list: local.listChatFiles, read: local.readChatFile };
}

/** The chat's worktree files, read from this computer. Always re-read when asked: it is local. */
export function localExplorerQuery(local: LocalChatFiles) {
	return queryOptions({
		queryKey: ["local-chat-files", local.folder, local.sessionId],
		queryFn: async (): Promise<WorkspaceExplorerListing> => {
			const listing = await localBridge().list(local.folder, local.sessionId);
			return { root: null, paths: listing.paths };
		},
		staleTime: 0,
	});
}

/** One worktree file's text; throws a short reason when it has none. */
export function localSourceQuery(local: LocalChatFiles, path?: string) {
	return queryOptions({
		queryKey: ["local-chat-file", local.folder, local.sessionId, path],
		queryFn: async (): Promise<WorkspaceSourceFile | null> => {
			if (!path) return null;
			const file = await localBridge().read(
				local.folder,
				local.sessionId,
				path,
			);
			if ("binary" in file) throw new Error("This file isn't text.");
			if ("tooLarge" in file)
				throw new Error("This file is too large to show.");
			return { path, text: file.text, version: file.version };
		},
		staleTime: 0,
		retry: false,
	});
}

/** An image the chat names, read from this computer for its preview. */
export function localImageQuery(local: LocalChatFiles, path: string) {
	return queryOptions({
		queryKey: ["local-chat-image", local.folder, local.sessionId, path],
		queryFn: async (): Promise<WorkspaceFilePreview> => {
			const read = desktopBridge()?.local?.readChatImage;
			if (!read)
				return {
					kind: "unavailable",
					reason: "Update the ytimesy app to see images here.",
				};
			try {
				const image = await read(local.folder, local.sessionId, path);
				return "tooLarge" in image
					? { kind: "unavailable", reason: "This image is too large to show." }
					: { kind: "image", dataUrl: image.dataUrl };
			} catch (error) {
				return {
					kind: "unavailable",
					reason: desktopErrorMessage(error, "Could not open that image."),
				};
			}
		},
		staleTime: 0,
		retry: false,
	});
}
