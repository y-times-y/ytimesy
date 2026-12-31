import { heldRunsHere } from "./chat-place-toggle";
import { type LocalChatListEntry, localTurnStatus } from "./local-chat-reads";
import type { Project } from "./projects";
import type { SidebarChat } from "./sidebar-chats";

/**
 * The one list of this computer's chats that have no record on the server:
 * every chat the app's own store holds under a folder and not (yet) under a
 * project, whether a coding agent's session was brought in as it or the person
 * made it here. The sidebar, its search and its project filter read this and
 * nothing else; a row is the same thread row every chat has, a chat on this
 * computer. Where it came from is only a tag, shown in a tooltip.
 *
 * A chat the server also lists (it has a project) is not here: it is in the
 * server's list, and the two are the same chat.
 */

/** The last path segment of a folder: the name a folder's chats are grouped under. */
export function folderDisplayName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
}

const FOLDER_GROUP_PREFIX = "folder:";

/**
 * A folder as the group its chats hang under. A label, not a project: it has
 * no record anywhere, its name is the folder's last segment, and its id is
 * stable per folder (so its colour is). Never a repository.
 */
export function folderGroupProject(folder: string): Project {
	const name = folderDisplayName(folder);
	return {
		id: `${FOLDER_GROUP_PREFIX}${folder}`,
		name,
		repositoryId: 0,
		installationId: 0,
		fullName: name,
		branch: "",
		localFolderId: folder,
	};
}

/** Whether a row's project is a folder group (a label) and not one of the account's projects. */
export function isFolderGroup(project: Pick<Project, "id">) {
	return project.id.startsWith(FOLDER_GROUP_PREFIX);
}

/** The small state a row carries until its history is in (nothing once it is). */
export function historyNote(history: "pending" | "missing" | undefined) {
	if (history === "pending")
		return {
			kind: "loading",
			label: "Loading history from the original session file",
		} as const;
	if (history === "missing")
		return {
			kind: "missing",
			label:
				"The original session could not be read. It may have been moved or deleted.",
		} as const;
	return null;
}

/** The laptop icon's tooltip: where the chat runs, and (only as a tag) where it began. */
export function computerTitle(chat: Pick<SidebarChat, "sourceLabel">) {
	return chat.sourceLabel
		? `Runs on this computer · from ${chat.sourceLabel}`
		: "Runs on a computer";
}

export type LocalThreadRow = {
	readonly chat: SidebarChat;
	readonly project: Project;
};

/** One chat of the store as the sidebar's own thread row. */
function threadRow(entry: LocalChatListEntry, folder: string): LocalThreadRow {
	// A brought-in session is dated by its own last activity, never by the import.
	const at = entry.imported?.originalUpdatedAt ?? entry.updatedAt;
	const date = new Date(at).toISOString();
	return {
		project: folderGroupProject(folder),
		chat: {
			id: entry.id,
			title: entry.title?.trim() || "Untitled session",
			updatedAt: date,
			createdAt: date,
			executionPlace: "device",
			localOnly: true,
			// The store's own turn state: a chat working here lists as Working while another is open.
			turnStatus: localTurnStatus(entry.state),
			...(entry.waitingOn ? { waitingOn: entry.waitingOn } : {}),
			...(entry.workedSince
				? { workedSince: new Date(entry.workedSince).toISOString() }
				: {}),
			...(entry.imported ? { sourceLabel: entry.imported.from } : {}),
			...(entry.imported?.history ? { history: entry.imported.history } : {}),
			// Only a model the chat's source named: nothing is guessed for a row.
			...(entry.model ? { listedModelId: entry.model } : {}),
			...(entry.branch ? { workingBranch: entry.branch } : {}),
		},
	};
}

/** The store's chats with no project, as thread rows (the sidebar sorts, groups and folds them like any thread). */
export function localThreadRows(
	entries: readonly LocalChatListEntry[],
): LocalThreadRow[] {
	return entries.flatMap((entry) =>
		// The same rule as the composer's place (chatRunsHere): a row marked as on
		// this computer is never shown as Cloud. A chat that moved to the cloud is
		// the server's now (same id): this copy is a snapshot. One with a project
		// is in that project's list.
		heldRunsHere(entry) && !entry.projectId
			? [threadRow(entry, entry.folder)]
			: [],
	);
}

/**
 * Whether the app on the computer lists a chat of its store somewhere: a
 * project's Super agent; a chat under a folder (its folder's group or its
 * project); a chat under a project. Not a chat moved to the cloud (the cloud's
 * list holds it) and not one with neither folder nor project (it has nowhere
 * to run). The web's list of that computer follows the same rule
 * (live-reads.ts), so both list the same chats.
 */
export function listedOnComputer(entry: {
	readonly role?: string | undefined;
	readonly folder?: string | undefined;
	readonly projectId?: string | undefined;
	readonly movedToCloud?: boolean | undefined;
}) {
	if (entry.role === "y2") return true;
	if (entry.movedToCloud) return false;
	return Boolean(entry.folder || entry.projectId);
}
