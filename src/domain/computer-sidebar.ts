import { type LocalChatListEntry, withLocalChats } from "./local-chat-reads";
import { localProjectToProject } from "./local-projects";
import { type LocalThreadRow, localThreadRows } from "./local-thread-list";
import type { Project } from "./projects";
import type { ChatWaitingOn, SidebarChat } from "./sidebar-chats";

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
		/** What it waits on from the person (absent from an older app). */
		readonly waitingOn?: ChatWaitingOn;
		/** When its present stretch of work began (absent from an older app). */
		readonly workedSince?: number;
		readonly updatedAt: number;
		/** The name of the chat's folder on that computer (its last segment). */
		readonly group?: string;
		/** The project of the computer the chat belongs to (as the app on it lists it). */
		readonly projectId?: string;
		/** The project's Super agent (Y²). */
		readonly role?: "y2";
		readonly model?: string;
		readonly importedFrom?: string;
		readonly incomplete?: boolean;
	}[];
	readonly groups: readonly { name: string; count: number }[];
	readonly folders: readonly { id: string; name: string }[];
	/** The computer's projects (absent from an older app): each with its Super agent and its folder's opaque id. */
	readonly projects?: readonly {
		readonly id: string;
		readonly name: string;
		readonly y2: boolean;
		readonly y2ChatId: string;
		/** The person archived the project's first Super agent on that computer. */
		readonly y2Archived?: true;
		readonly folderId?: string;
	}[];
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
	// A chat belongs to a project the computer listed; any other is under its folder.
	const listed = new Set((answer.projects ?? []).map((project) => project.id));
	return answer.rows.map((row) => ({
		id: row.id,
		title: row.title,
		folder: row.group ?? computerName,
		...(row.projectId && listed.has(row.projectId)
			? {
					projectId: row.projectId,
					...(row.role === "y2" ? { role: "y2" as const } : {}),
				}
			: {}),
		state: row.state,
		...(row.waitingOn ? { waitingOn: row.waitingOn } : {}),
		...(row.workedSince ? { workedSince: row.workedSince } : {}),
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

/** Where a new chat in a computer's project starts: that computer, in the project's folder (its opaque id). */
export type ComputerProjectPlace = {
	readonly deviceId: string;
	readonly folderId: string;
};

/**
 * The computer's projects as the page lists projects (the desktop's own
 * conversion), each project's chats as the desktop lists them (its Super agent
 * among them), and where a new chat of each project starts.
 */
export function computerProjects(
	computer: ListedComputer,
	answer: ComputerListAnswer,
): {
	readonly projects: readonly Project[];
	readonly chats: ReadonlyMap<string, readonly SidebarChat[]>;
	readonly places: ReadonlyMap<string, ComputerProjectPlace>;
} {
	const listed = answer.projects ?? [];
	const entries = computerListEntries(answer, computer.name);
	const chats = new Map<string, readonly SidebarChat[]>();
	const places = new Map<string, ComputerProjectPlace>();
	for (const project of listed) {
		chats.set(
			project.id,
			withLocalChats<SidebarChat>([], entries, project.id).map((chat) => ({
				...chat,
				deviceId: computer.id,
				computerName: computer.name,
			})),
		);
		if (project.folderId)
			places.set(project.id, {
				deviceId: computer.id,
				folderId: project.folderId,
			});
	}
	return {
		projects: listed.map(({ y2Archived, ...project }) => ({
			...localProjectToProject({ ...project, folder: project.name }),
			// No row waits for an archived one; the rows the computer lists still show.
			...(y2Archived ? { ySquaredArchived: true, ySquaredIds: null } : {}),
		})),
		chats,
		places,
	};
}

/** The page's projects, then the computers' (the same list back when there are none). */
export function withComputerProjects(
	projects: readonly Project[],
	computers: readonly Project[],
): readonly Project[] {
	if (!computers.length) return projects;
	const known = new Set(projects.map((project) => project.id));
	return [
		...projects,
		...computers.filter((project) => !known.has(project.id)),
	];
}
