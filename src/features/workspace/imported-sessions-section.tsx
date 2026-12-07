import { useEffect, useMemo } from "react";
import type { LocalChatListEntry } from "#/domain/local-chat-reads";
import {
	type ImportedThreadRow,
	importedChatGroups,
	importedThreadRows,
} from "#/domain/session-import-view";
import { useAllowedFolders } from "../local-import/use-session-scan";

/**
 * Chats the bulk import made from coding-agent sessions, handed to the
 * sidebar as ordinary thread rows (their folder is the project). Renders
 * nothing itself: the Threads list sorts, groups and settles them like any
 * thread. Lazy, so a browser never loads the desktop-only reads. Desktop app
 * with local storage only.
 */
export function ImportedSessionsFeed({
	entries,
	onRows,
}: {
	readonly entries: readonly LocalChatListEntry[];
	readonly onRows: (rows: readonly ImportedThreadRow[]) => void;
}) {
	const allowed = useAllowedFolders(true);
	const rows = useMemo(
		() => importedThreadRows(importedChatGroups(entries, allowed)),
		[entries, allowed],
	);
	useEffect(() => {
		onRows(rows);
		return () => onRows([]);
	}, [rows, onRows]);
	return null;
}
