import type { FileChangeEntry } from "./session-item";
import { fileChangeForPath } from "./workspace-file-tree";

/** Where a clicked file name came from: an edit tool call, or anything else (prose, a read). */
export type FileClickOrigin = "edit" | undefined;

/** Opens a file named in the chat; `from: "edit"` when an edit tool call named it. */
export type OpenFile = (path: string, from?: FileClickOrigin) => void;

/**
 * The side panel a click on a file name opens. An edit's file opens in
 * Changes, focused on that file, while the chat's changes still list it; a
 * mention in prose, a read, or an edit whose diff is gone (reverted, deleted
 * with nothing left to show, no changes) opens the file in Files.
 */
export function panelForFileClick(
	path: string,
	from: FileClickOrigin,
	changes: readonly FileChangeEntry[],
): { view: "diff" | "files"; path: string } {
	const listed = from === "edit" ? fileChangeForPath(changes, path) : undefined;
	return listed ? { view: "diff", path: listed.path } : { view: "files", path };
}
