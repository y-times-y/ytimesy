import {
	countLabel,
	foundAgents,
	type SessionScan,
} from "./agent-session-counts";
import { AGENT_SESSIONS_LISTED } from "./agent-sessions-view";
import type { LocalChatListEntry } from "./local-chat-reads";
import type { LocalAgent } from "./local-import-view";
import type { Project } from "./projects";
import type { SidebarChat } from "./sidebar-chats";

/**
 * The bulk import of coding-agent sessions, as the page sees it: a job the
 * desktop app runs in the background (newest session first, one at a time) that
 * copies each session's history into the local chat store. Counts and states
 * only; nothing here is content and none of it goes to the server.
 */
export type SessionImportStatus = {
	readonly phase: "idle" | "running" | "cancelled";
	/** Sessions in the list (the newest 300 at most). */
	readonly total: number;
	/** Listed sessions already in the store as chats. */
	readonly imported: number;
	/** Listed sessions not in the store yet. */
	readonly pending: number;
	/** This run: sessions handled so far, and sessions it will handle. */
	readonly done: number;
	readonly runTotal: number;
	/** This run: sessions whose original could not be read (the chat stays listed and says so). */
	readonly failed: number;
	/** Listed sessions whose history is not in yet (still being read from the original file). */
	readonly loading: number;
};

export const IDLE_IMPORT: SessionImportStatus = {
	phase: "idle",
	total: 0,
	imported: 0,
	pending: 0,
	done: 0,
	runTotal: 0,
	failed: 0,
	loading: 0,
};

/** One agent's line in the card: its name and how many sessions it has ("300+" when cut). */
export type ImportAgentRow = {
	readonly agent: LocalAgent;
	readonly name: string;
	readonly label: string;
};

export type ImportCardView =
	| { readonly kind: "off" }
	| { readonly kind: "scanning" }
	| { readonly kind: "error" }
	| { readonly kind: "none" }
	| {
			readonly kind: "found";
			/** The total row: "128 sessions". */
			readonly heading: string;
			/** One row per agent that has sessions, most first. */
			readonly rows: readonly ImportAgentRow[];
			readonly action: "Import";
	  }
	| {
			readonly kind: "importing";
			readonly line: string;
			readonly rows: readonly ImportAgentRow[];
			readonly failedLine: string | null;
	  }
	| {
			readonly kind: "done";
			readonly heading: string;
			readonly rows: readonly ImportAgentRow[];
			/** Only when sessions appeared since: "Import new (4)". */
			readonly action: string | null;
			readonly failedLine: string | null;
	  };

const sessions = (n: number) => (n === 1 ? "1 session" : `${n} sessions`);

/** "N could not be imported" (the tooltip says they were skipped), or null. */
export function failedLine(failed: number) {
	return failed > 0 ? `${failed} could not be imported` : null;
}

/**
 * One quiet line while it runs: the chats listed so far, then the histories
 * still being read ("Imported 41 of 300", "Loading history 120 of 300").
 */
export function progressLine(status: SessionImportStatus) {
	if (status.done < status.runTotal || status.loading === 0)
		return `Imported ${status.done} of ${status.runTotal}`;
	return `Loading history ${Math.max(0, status.total - status.loading)} of ${status.total}`;
}

/** The bar's fill, 0 to 100: chats listed while the list fills, then histories in. */
export function progressPercent(status: SessionImportStatus) {
	const listing = status.done < status.runTotal || status.loading === 0;
	const [part, whole] = listing
		? [status.done, status.runTotal]
		: [status.total - status.loading, status.total];
	return whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0;
}

/** The small state an imported chat's row carries until its history is in (nothing once it is). */
export function importedRowNote(history: ImportedChatRow["history"]) {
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

/** The agents that have sessions, most first (agents with none are left out). */
export function importAgentRows(scan: SessionScan): ImportAgentRow[] {
	if (scan.kind !== "ready") return [];
	const answer = scan.answer;
	return foundAgents(answer).map((entry) => ({
		agent: entry.agent,
		name: entry.name,
		label: countLabel(entry.count, answer),
	}));
}

/** What the card shows, from the scan of this computer and the import's status. */
export function importCardView(
	scan: SessionScan,
	status: SessionImportStatus,
): ImportCardView {
	if (scan.kind === "off") return { kind: "off" };
	if (status.phase === "running")
		return {
			kind: "importing",
			line: progressLine(status),
			rows: importAgentRows(scan),
			failedLine: failedLine(status.failed),
		};
	if (scan.kind === "scanning") return { kind: "scanning" };
	if (scan.kind === "error") return { kind: "error" };
	const found = foundAgents(scan.answer);
	if (found.length === 0 && status.imported === 0) return { kind: "none" };
	const total = scan.answer.sessions.length;
	const capped = scan.answer.truncated && total >= AGENT_SESSIONS_LISTED;
	if (status.imported > 0)
		return {
			kind: "done",
			heading: `Imported ${sessions(status.imported)}`,
			rows: importAgentRows(scan),
			action: status.pending > 0 ? `Import new (${status.pending})` : null,
			failedLine: failedLine(status.failed),
		};
	return {
		kind: "found",
		heading: `${capped ? `${AGENT_SESSIONS_LISTED}+` : total} ${total === 1 && !capped ? "session" : "sessions"}`,
		rows: importAgentRows(scan),
		action: "Import",
	};
}

/** The modal's title and its one line under it (the off state keeps its own line). */
export const IMPORT_TITLE = "Sessions detected";
export const IMPORT_SUBTITLE =
	"Found on this computer. Importing copies them here; nothing is uploaded.";

/**
 * What Esc does in the modal: Skip where the step can be skipped (setup), a
 * plain close otherwise, and nothing while an import runs (Cancel is the way
 * out, so a stray key never leaves one running unseen).
 */
export function escapeAction(
	kind: ImportCardView["kind"],
	canSkip: boolean,
): "skip" | "close" | "none" {
	if (kind === "importing") return "none";
	return canSkip ? "skip" : "close";
}

/** Where the import's detail lives, for a tooltip. */
export const IMPORT_DETAIL =
	"Copies the history into this app on this computer. Nothing is uploaded. Each history is read from its original file as it loads.";

/** The last path segment of a folder: the project name an imported session is grouped under. */
export function folderDisplayName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
}

export type ImportedChatRow = {
	readonly id: string;
	readonly title: string;
	readonly from: string;
	readonly originalUpdatedAt: number;
	/** Absent once the history is in: still being read from the original file, or it could not be read. */
	readonly history?: "pending" | "missing";
	/** The session's git branch, when the list carries it (searched, not shown). */
	readonly branch?: string;
};

export type ImportedFolderGroup = {
	readonly folder: string;
	readonly name: string;
	readonly chats: readonly ImportedChatRow[];
	/** More than five in a folder: the group starts collapsed. */
	readonly collapsed: boolean;
	readonly latestAt: number;
};

/**
 * A bulk-imported chat that has not been continued: it lives only here. One
 * the server lists under a project has its own record (its first message
 * made it), so it is a regular chat in that project.
 */
function isUnadoptedImport<
	T extends {
		readonly imported?: unknown;
		readonly projectId?: string | undefined;
	},
>(entry: T): entry is T & { readonly imported: NonNullable<T["imported"]> } {
	return Boolean(entry.imported) && !entry.projectId;
}

/** Chats the bulk import made, as the sidebar's own groups: by folder, newest activity first. */
export function importedChatGroups(
	entries: readonly LocalChatListEntry[],
): ImportedFolderGroup[] {
	const groups = new Map<string, ImportedChatRow[]>();
	for (const entry of entries) {
		if (!isUnadoptedImport(entry) || !entry.folder) continue;
		const list = groups.get(entry.folder) ?? [];
		list.push({
			id: entry.id,
			title: entry.title?.trim() || "Untitled session",
			from: entry.imported.from,
			originalUpdatedAt: entry.imported.originalUpdatedAt,
			...(entry.imported.history ? { history: entry.imported.history } : {}),
			...(entry.branch ? { branch: entry.branch } : {}),
		});
		groups.set(entry.folder, list);
	}
	return [...groups.entries()]
		.map(([folder, chats]) => {
			const sorted = [...chats].sort(
				(a, b) => b.originalUpdatedAt - a.originalUpdatedAt,
			);
			return {
				folder,
				name: folderDisplayName(folder),
				chats: sorted,
				collapsed: sorted.length > 5,
				latestAt: sorted[0]?.originalUpdatedAt ?? 0,
			};
		})
		.sort((a, b) => b.latestAt - a.latestAt || a.name.localeCompare(b.name));
}

/** Imported chats never count as recent activity: lists of real chats leave them out. */
export function withoutImported<
	T extends {
		readonly imported?: unknown;
		readonly projectId?: string | undefined;
	},
>(entries: readonly T[]): T[] {
	return entries.filter((entry) => !isUnadoptedImport(entry));
}

/**
 * An imported chat as the sidebar's own thread row takes it: the same chat
 * shape every thread has (the row is the one the Threads list uses), with the
 * session's own last-active time as its age. It carries no turn, so it never
 * reads as working, waiting or unread.
 */
export function importedSidebarChat(row: ImportedChatRow): SidebarChat {
	return {
		id: row.id,
		title: row.title,
		updatedAt: new Date(row.originalUpdatedAt).toISOString(),
		createdAt: new Date(row.originalUpdatedAt).toISOString(),
		...(row.branch ? { workingBranch: row.branch } : {}),
	};
}

/** A bulk-imported chat as one ordinary Threads row: its folder is its project. */
export type ImportedThreadRow = {
	readonly chat: SidebarChat;
	readonly project: Project;
	readonly imported: ImportedChatRow;
};

/**
 * The imported chats as plain thread rows (the Threads list sorts and folds
 * them like any thread: by their original last activity, old ones settle).
 */
export function importedThreadRows(
	groups: readonly ImportedFolderGroup[],
): ImportedThreadRow[] {
	return groups.flatMap((group) => {
		const project = importedFolderProject(group);
		return group.chats.map((imported) => ({
			chat: importedSidebarChat(imported),
			project,
			imported,
		}));
	});
}

/**
 * Imported threads of a folder that has become a project (the app's map of
 * folder path to project id) hang under that project, so the folder is one
 * group, not a project and a label. A project the list does not hold (archived,
 * another account) leaves its folder's rows where they were.
 */
export function importedRowsUnderProjects(
	rows: readonly ImportedThreadRow[],
	folderProjects: Readonly<Record<string, string>>,
	projects: readonly Project[],
): ImportedThreadRow[] {
	return rows.map((row) => {
		const id = folderProjects[row.project.localFolderId ?? ""];
		const project = id ? projects.find((entry) => entry.id === id) : undefined;
		return project ? { ...row, project } : row;
	});
}

/**
 * The folder an "Open as project" action would open: the folder of an imported
 * folder label that has no project yet. Null for a real project, and for a
 * folder whose project already exists.
 */
export function folderOpenAsProject(
	project: Project,
	folderProjects: Readonly<Record<string, string>>,
	projects: readonly Project[],
): string | null {
	if (!project.id.startsWith("imported:") || !project.localFolderId)
		return null;
	const existing = folderProjects[project.localFolderId];
	if (existing && projects.some((entry) => entry.id === existing)) return null;
	return project.localFolderId;
}

/**
 * The folder as the project the thread rows hang under: its name is the
 * project row's name, and the id is stable per folder (so its colour is).
 * Never a repository: nothing reads these numbers.
 */
export function importedFolderProject(group: ImportedFolderGroup): Project {
	return {
		id: `imported:${group.folder}`,
		name: group.name,
		repositoryId: 0,
		installationId: 0,
		fullName: group.name,
		branch: "",
		localFolderId: group.folder,
	};
}
