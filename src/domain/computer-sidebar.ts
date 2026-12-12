import type { LocalChatListEntry } from "./local-chat-reads";
import { type LocalThreadRow, localThreadRows } from "./local-thread-list";

/**
 * A local-only user's computer as the web sidebar shows it (docs/design/
 * local-only-chats.md 4.3). The computer answers `list` with its own chats;
 * the web turns that answer into the entries the desktop app reads from its
 * store, and then draws them with the desktop's own functions, so a chat of
 * the computer is the same row in the browser as in the app on it.
 */

/** What a computer's `list` op answers (display names and opaque ids, never a path). */
export type ComputerListAnswer = {
	readonly rows: readonly {
		readonly id: string;
		readonly title: string | null;
		readonly state: string;
		readonly updatedAt: number;
		/** The name of the chat's folder on that computer (its last segment). */
		readonly group?: string;
		readonly projectId?: string;
		readonly model?: string;
		readonly importedFrom?: string;
		readonly incomplete?: boolean;
	}[];
	readonly groups: readonly { name: string; count: number }[];
	readonly folders: readonly { id: string; name: string }[];
	readonly next?: string;
};

export type ListedComputer = { readonly id: string; readonly name: string };

/**
 * The answer as the desktop's list entries. A folder is known only by its
 * name here, which is all the sidebar shows of it; a chat with no folder is
 * grouped under the computer's name.
 */
export function computerListEntries(
	answer: ComputerListAnswer,
	computerName = "",
): LocalChatListEntry[] {
	return answer.rows.map((row) => ({
		id: row.id,
		title: row.title,
		folder: row.group ?? computerName,
		state: row.state,
		updatedAt: row.updatedAt,
		itemsRev: 0,
		complete: row.incomplete !== true,
		localOnly: true,
		...(row.model ? { model: row.model } : {}),
		...(row.importedFrom
			? {
					imported: {
						from: row.importedFrom,
						originalUpdatedAt: row.updatedAt,
					},
				}
			: {}),
	}));
}

/** The computer's chats as the sidebar's thread rows, each naming the computer that holds it. */
export function computerThreadRows(
	computer: ListedComputer,
	answer: ComputerListAnswer,
): LocalThreadRow[] {
	return localThreadRows(computerListEntries(answer, computer.name)).map(
		(row) => ({
			project: row.project,
			chat: {
				...row.chat,
				deviceId: computer.id,
				computerName: computer.name,
			},
		}),
	);
}
