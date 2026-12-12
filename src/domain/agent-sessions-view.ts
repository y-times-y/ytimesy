import { LOCAL_AGENT_NAMES, type LocalAgent } from "./local-import-view";

/**
 * One coding-agent session on this computer, as the desktop's "Continue a
 * session" list shows it. The title is content: it goes only to the app's own
 * page, never to the ytimesy server.
 */
export type AgentSessionRow = {
	readonly agent: LocalAgent;
	/** Opaque (a hash the app keeps the real reference for): no path or store id. */
	readonly id: string;
	readonly title: string | null;
	/** The folder the work was in: its Git work tree root, or the folder itself. */
	readonly folder: string;
	/** The folder as shown (`~/code/app`). */
	readonly display: string;
	readonly branch: string | null;
	readonly messages: number;
	/** Milliseconds since the epoch. */
	readonly updatedAt: number;
	/**
	 * This session's chat was continued here and the original has newer
	 * messages since: the row offers "Import as new chat". Absent in older apps.
	 */
	readonly newer?: true;
};

/** The one action of a row whose original has newer messages. */
export const IMPORT_AS_NEW = "Import as new chat";
/** What that action does, for its tooltip. */
export const IMPORT_AS_NEW_DETAIL =
	"Makes a second chat from the original. Your chat here stays as it is.";

/** The quiet line of such a row. */
export function newerLine(agent: LocalAgent) {
	return `Newer in ${LOCAL_AGENT_NAMES[agent]}`;
}

export type AgentSessionsProblem = {
	readonly agent: LocalAgent;
	/** One short line. */
	readonly message: string;
};

export type AgentSessionsAnswer = {
	readonly sessions: readonly AgentSessionRow[];
	/** Per agent, never fatal. */
	readonly problems: readonly AgentSessionsProblem[];
	/** Sessions left out because the agent does not record a folder. */
	readonly withoutFolder: number;
	/** The list was cut at its bound; the rest are older. */
	readonly truncated: boolean;
};

export type AgentSessionsRequest = {
	/** Matches the title, folder, branch and agent name; empty: all. */
	readonly query?: string;
	/** Reads the machine again instead of the brief cache. */
	readonly refresh?: boolean;
};

/** A session read and ready to continue; the history itself stays in the app until the first message is sent. */
export type PreparedImportView = {
	/** One-time: the first send with it brings the history in. */
	readonly importId: string;
	readonly agent: LocalAgent;
	readonly title: string | null;
	readonly messages: number;
	readonly folder: string;
	readonly display: string;
	/** The session's folder is not on this computer: the first message creates it. */
	readonly folderGone: boolean;
	/** The app already allowed the session's folder when the person chose the session (it exists and is safe to work in): no folder step. */
	readonly folderAllowed?: boolean;
	/** One short line when the chat works somewhere else than the session did; else null. */
	readonly folderNote: string | null;
	/** Part of a very long session was left out. */
	readonly leftOut: boolean;
	/** The agent will see the latest history only. */
	readonly trimmed: boolean;
};

/** A chosen session, imported: the chat it became. */
export type OpenedSessionView = {
	readonly chatId: string;
	readonly folder: string;
};

export type AdoptImportAnswer =
	| ({ readonly ok: true } & OpenedSessionView)
	| { readonly ok: false; readonly message: string };

export type PrepareImportAnswer =
	| { readonly ok: true; readonly prepared: PreparedImportView }
	| {
			readonly ok: false;
			readonly reason: "unknown" | "unreadable" | "empty";
			readonly message: string;
	  };

/** The newest sessions the list holds. */
export const AGENT_SESSIONS_LISTED = 300;

/** Where each agent keeps its sessions, for the empty line's tooltip. */
export const AGENT_SESSION_PLACES: Readonly<Record<LocalAgent, string>> = {
	claude: "~/.claude/projects",
	codex: "~/.codex/sessions",
	opencode: "~/.local/share/opencode/opencode.db",
	pi: "~/.pi/agent/sessions",
	grok: "~/.grok/sessions",
	gemini: "~/.gemini/tmp",
	cursor: "~/.cursor/chats and the Cursor app's data",
};

export function noSessionsLine(agent: LocalAgent) {
	return `No ${LOCAL_AGENT_NAMES[agent]} sessions found`;
}

export type AgentSessionFolderGroup = {
	readonly folder: string;
	readonly display: string;
	readonly current: boolean;
	readonly sessions: readonly AgentSessionRow[];
	readonly latestAt: number;
};

/** Sessions grouped by folder: the current folder first, then the most recently active. */
export function groupSessionsByFolder(
	sessions: readonly AgentSessionRow[],
	currentFolder?: string | null,
): AgentSessionFolderGroup[] {
	const groups = new Map<string, AgentSessionRow[]>();
	for (const session of sessions) {
		const list = groups.get(session.folder);
		if (list) list.push(session);
		else groups.set(session.folder, [session]);
	}
	return [...groups.entries()]
		.map(([folder, rows]) => {
			const sorted = [...rows].sort((a, b) => b.updatedAt - a.updatedAt);
			return {
				folder,
				display: sorted[0]?.display ?? folder,
				current: folder === currentFolder,
				sessions: sorted,
				latestAt: sorted[0]?.updatedAt ?? 0,
			};
		})
		.sort((a, b) =>
			a.current !== b.current
				? a.current
					? -1
					: 1
				: b.latestAt - a.latestAt || a.folder.localeCompare(b.folder),
		);
}

const searchKeys = new WeakMap<AgentSessionRow, string>();

/** The lowercase text a search looks in, built once per row (rows are replaced, never edited). */
export function sessionSearchKey(row: AgentSessionRow) {
	let key = searchKeys.get(row);
	if (key === undefined) {
		key = [
			row.title ?? "",
			row.folder,
			row.display,
			row.branch ?? "",
			LOCAL_AGENT_NAMES[row.agent],
		]
			.join("\n")
			.toLowerCase();
		searchKeys.set(row, key);
	}
	return key;
}

/** The words of a search text: lowercase, split on spaces. */
export function searchWords(query: string) {
	return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** The rows that match every word (all of them for no words). */
export function filterSessions(
	rows: readonly AgentSessionRow[],
	query: string,
): readonly AgentSessionRow[] {
	const words = searchWords(query);
	if (words.length === 0) return rows;
	return rows.filter((row) => {
		const key = sessionSearchKey(row);
		return words.every((word) => key.includes(word));
	});
}

/** Whether a row matches a search text (every word must appear). */
export function sessionMatches(row: AgentSessionRow, query: string) {
	return filterSessions([row], query).length === 1;
}

/** A list row of the dialog: a folder's heading or one session, flat so the list can be windowed. */
export type AgentSessionListItem =
	| { readonly kind: "folder"; readonly group: AgentSessionFolderGroup }
	| {
			readonly kind: "session";
			readonly session: AgentSessionRow;
			readonly folder: string;
	  };

/** The groups as one flat list: each folder's heading, then its sessions. */
export function flattenGroups(
	groups: readonly AgentSessionFolderGroup[],
): AgentSessionListItem[] {
	const items: AgentSessionListItem[] = [];
	for (const group of groups) {
		items.push({ kind: "folder", group });
		for (const session of group.sessions)
			items.push({ kind: "session", session, folder: group.folder });
	}
	return items;
}

const OLD_DATE = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
});

/** "just now", "5 min ago", "3 h ago", "2 d ago", else the date. */
export function sessionAge(updatedAt: number, now: number) {
	const seconds = Math.max(0, Math.round((now - updatedAt) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
	if (seconds < 30 * 86_400) return `${Math.floor(seconds / 86_400)} d ago`;
	return OLD_DATE.format(updatedAt);
}
