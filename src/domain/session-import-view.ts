import {
	countLabel,
	foundAgents,
	type SessionScan,
} from "./agent-session-counts";
import { AGENT_SESSIONS_LISTED } from "./agent-sessions-view";
import type { LocalChatListEntry } from "./local-chat-reads";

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
	/** This run: sessions that could not be read or written (skipped). */
	readonly failed: number;
};

export const IDLE_IMPORT: SessionImportStatus = {
	phase: "idle",
	total: 0,
	imported: 0,
	pending: 0,
	done: 0,
	runTotal: 0,
	failed: 0,
};

export type ImportCardView =
	| { readonly kind: "off" }
	| { readonly kind: "scanning" }
	| { readonly kind: "error" }
	| { readonly kind: "none" }
	| {
			readonly kind: "found";
			readonly heading: string;
			/** "100 Claude Code · 28 Codex": agents with none are left out. */
			readonly split: string;
			readonly action: "Import";
	  }
	| {
			readonly kind: "importing";
			readonly line: string;
			readonly failedLine: string | null;
	  }
	| {
			readonly kind: "done";
			readonly heading: string;
			/** Only when sessions appeared since: "Import new (4)". */
			readonly action: string | null;
			readonly failedLine: string | null;
	  };

const sessions = (n: number) => (n === 1 ? "1 session" : `${n} sessions`);

/** "N could not be imported" (the tooltip says they were skipped), or null. */
export function failedLine(failed: number) {
	return failed > 0 ? `${failed} could not be imported` : null;
}

/** One quiet line while it runs. */
export function progressLine(status: SessionImportStatus) {
	return `Importing ${Math.min(status.done + 1, status.runTotal)} of ${status.runTotal}`;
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
			action: status.pending > 0 ? `Import new (${status.pending})` : null,
			failedLine: failedLine(status.failed),
		};
	return {
		kind: "found",
		heading: `${capped ? `${AGENT_SESSIONS_LISTED}+` : total} ${total === 1 && !capped ? "session" : "sessions"} found`,
		split: found
			.map((entry) => `${countLabel(entry.count, scan.answer)} ${entry.name}`)
			.join(" · "),
		action: "Import",
	};
}

/** Where the import's detail lives, for a tooltip. */
export const IMPORT_DETAIL =
	"Copies the history into this app on this computer. Nothing is uploaded.";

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
	/** The folder is not one this computer lets chats work in yet: the row says "Add folder to continue". */
	readonly needsFolder: boolean;
};

export type ImportedFolderGroup = {
	readonly folder: string;
	readonly name: string;
	readonly chats: readonly ImportedChatRow[];
	/** More than five in a folder: the group starts collapsed. */
	readonly collapsed: boolean;
	readonly latestAt: number;
};

/** Chats the bulk import made, as the sidebar's own groups: by folder, newest activity first. */
export function importedChatGroups(
	entries: readonly LocalChatListEntry[],
	allowedFolders: readonly string[],
): ImportedFolderGroup[] {
	const groups = new Map<string, ImportedChatRow[]>();
	for (const entry of entries) {
		if (!entry.imported || !entry.folder) continue;
		const list = groups.get(entry.folder) ?? [];
		list.push({
			id: entry.id,
			title: entry.title?.trim() || "Untitled session",
			from: entry.imported.from,
			originalUpdatedAt: entry.imported.originalUpdatedAt,
			needsFolder: !allowedFolders.includes(entry.folder),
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
export function withoutImported<T extends { readonly imported?: unknown }>(
	entries: readonly T[],
): T[] {
	return entries.filter((entry) => !entry.imported);
}
