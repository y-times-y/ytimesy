import { queryOptions } from "@tanstack/react-query";
import { desktopBridge } from "#/domain/desktop-bridge";
import type {
	WorkspaceExplorerListing,
	WorkspaceSourceFile,
} from "#/domain/workspace-explorer";

/** A chat that runs on this computer: its worktree is read through the desktop app. */
export type LocalChatFiles = {
	readonly folder: string;
	readonly sessionId: string;
};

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
			return { path, text: file.text };
		},
		staleTime: 0,
		retry: false,
	});
}
