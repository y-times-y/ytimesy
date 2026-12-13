import { queryOptions } from "@tanstack/react-query";
import {
	desktopBridge,
	type TerminalPanelBridge,
} from "#/domain/desktop-bridge";
import { desktopErrorMessage } from "#/domain/desktop-errors";
import type { FileChangeEntry } from "#/domain/session-item";
import type {
	WorkspaceExplorerListing,
	WorkspaceSourceFile,
} from "#/domain/workspace-explorer";
import type { RemoteBrowserAccess } from "./remote-browser";

/**
 * How the panels reach a chat's worktree: through the desktop app here (the
 * bridge), or through the web's channel to the app on the computer the chat
 * runs on (remote-chat-access.ts). Same calls, same answers.
 */
export type LocalChatAccess = {
	list(): Promise<{ paths: string[]; truncated: boolean }>;
	read(
		path: string,
	): Promise<
		| { text: string; truncated: boolean; version?: string }
		| { binary: true }
		| { tooLarge: true }
	>;
	/** Absent: the files are shown read-only. */
	write?(
		path: string,
		text: string,
		base: LocalSaveBase,
	): Promise<LocalSaveResult>;
	changes(): Promise<readonly FileChangeEntry[]>;
	/** A computer reached over the web, not this app. */
	readonly remote?: true;
	/** The Terminal tab's shell on that computer (the same shape as the app's own). */
	readonly terminal?: TerminalPanelBridge;
	/** The Browser tab: the chat's page in the built-in browser of the app there. */
	readonly browser?: RemoteBrowserAccess;
};

/**
 * A chat whose worktree the panels read: on this computer (the desktop app,
 * `folder` is the picked folder) or, with `access`, on another computer of
 * the same person (the web's channel; `folder` then only keys the caches).
 */
export type LocalChatFiles = {
	readonly folder: string;
	readonly sessionId: string;
	readonly access?: LocalChatAccess;
};

/** Whether the worktree's files can be saved from here (an older app shows them read-only). */
export function canEditLocalFiles(local?: LocalChatFiles) {
	if (local?.access) return Boolean(local.access.write);
	return Boolean(desktopBridge()?.local?.writeChatFile);
}

/** What a save started from: the version it read, or "keep mine" over a changed file. */
export type LocalSaveBase = { version: string } | { overwrite: true };
export type LocalSaveResult =
	| { saved: true; version: string }
	| { conflict: true; version: string };

/** The app's own words, without Electron's "Error invoking remote method" wrapper. */
function bridgeReason(error: unknown) {
	return new Error(desktopErrorMessage(error, "Could not save that file."));
}

/** Saves the page's text over a worktree file, on this computer only; nothing goes to the server. */
export async function saveLocalFile(
	local: LocalChatFiles,
	path: string,
	text: string,
	base: LocalSaveBase,
): Promise<LocalSaveResult> {
	if (local.access) {
		if (!local.access.write)
			throw new Error("Update the ytimesy app to save files.");
		return local.access.write(path, text, base);
	}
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
			if (local.access) return local.access.changes();
			const read = desktopBridge()?.local?.readChatChanges;
			return read ? await read(local.folder, local.sessionId) : [];
		},
		staleTime: 0,
		retry: false,
	});
}

/** One more try for a network failure; a computer's refusal is its answer. */
function retryUnlessRefused(failures: number, error: unknown) {
	return failures < 1 && !(error as { refusal?: boolean } | null)?.refusal;
}

function localBridge(chat: LocalChatFiles) {
	if (chat.access)
		return {
			list: () => chat.access?.list() ?? Promise.reject(),
			read: (_folder: string, _sessionId: string, path: string) =>
				chat.access?.read(path) ?? Promise.reject(),
		};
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
			const listing = await localBridge(local).list(
				local.folder,
				local.sessionId,
			);
			return { root: null, paths: listing.paths };
		},
		staleTime: 0,
		// A computer's own refusal (update the app, not allowed) shows at once.
		...(local.access ? { retry: retryUnlessRefused } : {}),
	});
}

/** One worktree file's text; throws a short reason when it has none. */
export function localSourceQuery(local: LocalChatFiles, path?: string) {
	return queryOptions({
		queryKey: ["local-chat-file", local.folder, local.sessionId, path],
		queryFn: async (): Promise<WorkspaceSourceFile | null> => {
			if (!path) return null;
			const file = await localBridge(local).read(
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
