import type { OpenCommands } from "./background-command";
import { localRouteId, parseLocalRevision } from "./local-route";
import type { SessionDeltaChange, SessionReadToken } from "./session-delta";
import type { SessionItem, SessionTurnStatus } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import type { SuperAgent } from "./super-agents";

/** A store chat's state as the turn status the sidebar reads (running, failed, else completed). */
export function localTurnStatus(
	state: string,
): "running" | "failed" | "completed" {
	return state === "running"
		? "running"
		: state === "failed"
			? "failed"
			: "completed";
}
/**
 * What the desktop app's `ytimesyDesktop.chats` reads return: a chat's page
 * and deltas from the local store, in the shapes the page already uses for the
 * server's reads (session-delta.ts, transcript-page.ts), so the page's data
 * layer is unchanged (docs/design/local-first-chats.md, phase 2).
 *
 * `local: false` means "read it from the server": this computer holds no copy,
 * the copy is incomplete, or the store is off. The page never treats that as
 * an error.
 */
export type LocalChatMiss = {
	readonly local: false;
	readonly reason: "off" | "absent" | "incomplete" | "moved";
};

/** The display fields the page last read from the server, kept beside the local copy. */
export type LocalViewFields = Record<string, unknown>;

/**
 * The model a chat of this computer's list names: what its composer shows. The
 * model of its last send or pick (kept in the chat's display fields), else the
 * route of its last turn, else the model an imported session's source named.
 * Undefined when none is known: a row then shows no model, never a guess.
 */
export function localChatListedModel(
	meta:
		| {
				readonly fields?: Record<string, unknown> | undefined;
				readonly route?:
					| { readonly modelId?: string; readonly revision?: string }
					| undefined;
				readonly model?: string | undefined;
		  }
		| null
		| undefined,
): string | undefined {
	const listed = meta?.fields?.listedModelId;
	if (typeof listed === "string" && listed.trim()) return listed.trim();
	const ran = meta?.route?.modelId?.trim();
	if (ran) {
		// Kept as the bare model and the login it ran on: a send names both.
		const login = parseLocalRevision(meta?.route?.revision)?.provider;
		return login ? localRouteId(login, ran) : ran;
	}
	return meta?.model?.trim() || undefined;
}

export type LocalChatListEntry = {
	readonly id: string;
	/** The title from the chat's first message (the same rule the server uses). */
	readonly title: string | null;
	readonly folder?: string;
	readonly branch?: string;
	/** The project the page last saw this chat listed under (so the sidebar can list it without the server). */
	readonly projectId?: string | undefined;
	/** The model an imported session last used, as its source names it; absent when it does not say. */
	readonly model?: string;
	/** A turn ran this chat on this computer alone: sends for it never go the server's way (local-only chats). */
	readonly localOnly?: boolean;
	/** The chat moved to the cloud (same id): this copy is a snapshot, the server holds the chat. */
	readonly movedToCloud?: boolean;
	/** The chat is the computer Y² (Super agent) of a project of this computer. */
	readonly role?: "y2";
	/** A Super agent's name and role (src/domain/super-agents.ts); absent for an unnamed primary. */
	readonly superAgentName?: string;
	readonly superAgentRole?: string;
	/** The person gave the chat its title: nothing else replaces it. */
	readonly named?: true;
	readonly state: string;
	/** What it waits on from the person; absent for nothing, and from an older app. */
	readonly waitingOn?: ChatWaitingOn;
	/** While it runs: when this stretch of work began (epoch ms; work-stretch.ts); absent from an older app. */
	readonly workedSince?: number;
	readonly updatedAt: number;
	readonly itemsRev: number;
	/** The local copy is the whole chat and not marked incomplete: the page may read it. */
	readonly complete: boolean;
	/** Set for a chat the bulk import made from a coding agent's session (the sidebar keeps these in their own groups). */
	readonly imported?: {
		/** The agent's name ("Claude Code"). */
		readonly from: string;
		/** When the session was last active, not when it was imported. */
		readonly originalUpdatedAt: number;
		/** Absent once the history is in: `pending` is still being read from the original, `missing` could not be read. */
		readonly history?: "pending" | "missing";
	};
};

/**
 * A chat the page was opened on by its address (a reload, the app starting on
 * the last open chat, a link): the server's list holds it, or this computer's
 * own list does. An imported session has no server record until it is
 * continued, so only the computer's list names it.
 */
export function chatKnownHere(
	chatId: string,
	serverChats: readonly { readonly id: string }[] | null | undefined,
	localEntries: readonly { readonly id: string }[] | null | undefined,
	/** In a browser: the chats the person's computers list live (the server holds no record of them). */
	computerChats?: readonly { readonly id: string }[],
) {
	return Boolean(
		serverChats?.some((chat) => chat.id === chatId) ||
			localEntries?.some((entry) => entry.id === chatId) ||
			computerChats?.some((chat) => chat.id === chatId),
	);
}

/** Whether this computer holds the whole chat (the list says so): its page is read from here, not rendered by the server. */
export function localChatHeldWhole(
	entries: readonly LocalChatListEntry[] | null | undefined,
	chatId: string,
) {
	return Boolean(
		entries?.some((entry) => entry.id === chatId && entry.complete),
	);
}

/** A project of this computer (local-only mode): a folder, held by the app alone, with no server row. */
export type LocalProjectEntry = {
	/** `local-` and 16 hex digits: stable, never the folder's name. */
	readonly id: string;
	readonly name: string;
	readonly folder: string;
	/** Whether the project has its computer Y² (the Super agent). */
	readonly y2: boolean;
	/** The project's Y² chat id on this computer (a UUID; the chat exists after its first message). */
	readonly y2ChatId: string;
	/** Its Super agents, the primary first (absent from an older app: the one primary). */
	readonly superAgents?: readonly SuperAgent[];
	/** The archived ones, restorable (absent from an app that cannot archive a project's first one). */
	readonly archivedSuperAgents?: readonly SuperAgent[];
};

export type LocalProjectList = {
	readonly projects: readonly LocalProjectEntry[];
};

/** The id of a project of this computer. */
export const LOCAL_PROJECT_ID = /^local-[0-9a-f]{16}$/;

export function isLocalProjectId(id: string | null | undefined): boolean {
	return typeof id === "string" && LOCAL_PROJECT_ID.test(id);
}

/**
 * A helper chat of a chat that stays on this computer (docs/local-helpers.md):
 * not a thread of its own in any list, shown in its lead's agent panel and
 * read by the Super agent. Its items are read like any chat's, by its id.
 */
export type LocalHelperListEntry = {
	readonly id: string;
	readonly parentId: string;
	readonly rootId: string;
	readonly role: string;
	readonly title: string;
	/** The task state the agent panel shows: working, waiting, idle, done, failed. */
	readonly taskState: string;
	/** What a waiting one is to be woken for ("Waiting for the CI run"). */
	readonly waitingFor?: string;
	/** The route it runs on (`local/<provider>/<model>`) and its reasoning level; an older app sends neither. */
	readonly modelId?: string;
	readonly reasoning?: string;
	/** The app was closed while its turn ran. */
	readonly interrupted: boolean;
	readonly updatedAt: number;
	readonly folder?: string;
};

/** A helper is read as its last few turns, as the cloud reads one as its last page. */
export const LOCAL_HELPER_TURNS = 3;

/**
 * A chat's helpers as another device reads them from the computer (the live
 * `helpers` op): their list rows and each one's last few turns, from which the
 * agents list and the finish cards are made (local-helper-tasks.ts).
 */
export type LocalHelperReads = {
	readonly helpers: readonly LocalHelperListEntry[];
	readonly pages: Readonly<
		Record<
			string,
			{
				readonly items: readonly SessionItem[];
				readonly turnStatus: SessionTurnStatus;
			}
		>
	>;
};

export type LocalChatList =
	| { readonly available: false }
	| {
			readonly available: true;
			readonly chats: readonly LocalChatListEntry[];
			/** Helper chats, apart from `chats`: a helper is never a top-level thread. */
			readonly helpers?: readonly LocalHelperListEntry[];
			/** The server's opaque folder id of each folder this computer allows, to its path (resolved here, never sent). */
			readonly folders?: Readonly<Record<string, string>>;
	  };

export type LocalChatPage =
	| LocalChatMiss
	| {
			readonly local: true;
			readonly chatId: string;
			/** The page as the server's page read carries it (cut, public). */
			readonly items: readonly SessionItem[];
			readonly hasOlderItems: boolean;
			/** False when `beforeId` is not in the chat (a restore rewrote it): the reader reads again. */
			readonly pageFound: boolean;
			readonly token: SessionReadToken;
			readonly turnStatus: SessionTurnStatus;
			readonly fields: LocalViewFields | null;
			readonly folder?: string;
			readonly branch?: string;
			/** What runs in the chat (absent from an older app). */
			readonly openCommands?: OpenCommands;
	  };

export type LocalChatSince =
	| LocalChatMiss
	| {
			readonly local: true;
			readonly token: SessionReadToken;
			readonly turnStatus: SessionTurnStatus;
			/** Null: nothing changed. Undefined: it cannot be told exactly; read the page. */
			readonly change: SessionDeltaChange | null | undefined;
			readonly fields: LocalViewFields | null;
			readonly branch?: string;
			readonly openCommands?: OpenCommands;
	  };

/** The hits of a text search over the chats this computer holds. */
export type LocalChatSearch = {
	readonly hits: readonly {
		readonly chatId: string;
		/** The matching message's place in the chat. */
		readonly position: number;
		/** A short piece of the message around the match. */
		readonly snippet: string;
	}[];
	/** True while some chats are not in the index yet. */
	readonly indexing: boolean;
	readonly indexed: number;
	readonly total: number;
};

export type LocalChatDetail =
	| LocalChatMiss
	| { readonly local: true; readonly json: string | null };

/** What the page tells the store about a chat it just read from the server (display fields only, no transcript). */
export type LocalViewNote = {
	readonly chatId: string;
	readonly fields?: LocalViewFields;
	readonly folder?: string;
	readonly branch?: string;
	/** The project the server lists this chat under. */
	readonly projectId?: string;
};

/** A server title that names no chat: empty, the untitled sentinel, or a neutral "Chat on <computer>" label. */
export function isNeutralChatTitle(title: string | null | undefined) {
	const text = (title ?? "").trim();
	return text === "" || text === "New session" || /^Chat on .+/.test(text);
}

/**
 * The sidebar's chats with this computer's own title where the server holds
 * only a neutral label. A title the server holds (a rename, an older chat)
 * wins: this phase still writes titles to the server. The same array comes
 * back when nothing changes.
 */
export function withLocalChatTitles<
	Chat extends { readonly id: string; readonly title: string },
>(
	chats: readonly Chat[],
	titles: ReadonlyMap<string, string> | null,
	named?: ReadonlySet<string>,
) {
	if (!titles?.size) return chats;
	let changed = false;
	const next = chats.map((chat) => {
		const local = titles.get(chat.id);
		// A title the person gave on this computer wins over any the server holds.
		if (
			!local ||
			(!named?.has(chat.id) && !isNeutralChatTitle(chat.title)) ||
			local === chat.title
		)
			return chat;
		changed = true;
		return { ...chat, title: local };
	});
	return changed ? next : chats;
}

/** The ids of chats whose title the person gave (they are never renamed by the server's or an import's title). */
export function localNamedChatIds(
	entries: readonly LocalChatListEntry[] | null,
): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const entry of entries ?? []) if (entry.named) ids.add(entry.id);
	return ids;
}

/** A chat of this computer's own list, in the sidebar's row shape. */
export type LocalListedChat = {
	readonly id: string;
	readonly title: string;
	readonly turnStatus: "running" | "failed" | "completed";
	readonly waitingOn?: ChatWaitingOn;
	readonly updatedAt: string;
	/** A chat of a project of this computer (local-only): it runs here, and the Y² of the project is its Super agent. */
	readonly executionPlace?: "device";
	readonly deviceId?: string;
	readonly role?: "y2";
	readonly chatRole?: "y2";
};

/**
 * The id the page gives this computer where the server would name a device
 * (the sidebar groups a computer's Super agent with that computer's threads).
 */
export const THIS_COMPUTER_ID = "this-computer";

/**
 * One project's sidebar list with this computer's chats added where the
 * server's list does not have them: only chats this computer holds whole and
 * has seen listed under that project. The server's row always wins for a chat
 * both list. The same array comes back when there is nothing to add. The
 * caller passes the entries only while the server's list cannot be read (an
 * answered list decides which chats exist: an archived or deleted chat must
 * not come back from the computer's copy).
 */
export function withLocalChats<
	Chat extends { readonly id: string; readonly title: string },
>(
	chats: readonly Chat[],
	entries: readonly LocalChatListEntry[] | null,
	projectId: string,
): readonly Chat[] {
	if (!entries?.length) return chats;
	const known = new Set(chats.map((chat) => chat.id));
	// A project of this computer: every chat in it runs here, and its Y² is a Super agent.
	const here = isLocalProjectId(projectId);
	const added = entries
		.filter(
			(entry) =>
				entry.complete && entry.projectId === projectId && !known.has(entry.id),
		)
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.map(
			(entry): LocalListedChat => ({
				id: entry.id,
				title: entry.title?.trim() || "New chat",
				turnStatus: localTurnStatus(entry.state),
				...(entry.waitingOn ? { waitingOn: entry.waitingOn } : {}),
				...(entry.workedSince
					? { workedSince: new Date(entry.workedSince).toISOString() }
					: {}),
				updatedAt: new Date(entry.updatedAt).toISOString(),
				...(entry.model ? { listedModelId: entry.model } : {}),
				...(here
					? {
							executionPlace: "device" as const,
							deviceId: THIS_COMPUTER_ID,
							...(entry.role === "y2"
								? { role: "y2" as const, chatRole: "y2" as const }
								: {}),
						}
					: {}),
			}),
		);
	// A listed chat's other fields are all optional in the sidebar's rows.
	return added.length ? [...chats, ...(added as unknown as Chat[])] : chats;
}

/** One day and model of the turns that ran on this computer alone (the Usage tab merges them in). */
export type LocalUsageRow = {
	readonly day: string;
	readonly modelId: string;
	readonly turns: number;
	readonly unknownTurns: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheReadTokens: number;
};

/**
 * The server's list with a chat shown as running when this computer's store
 * runs it: the server never hears of a turn the app runs here and lists it as
 * idle. Only ever to running (the store's "not running" can be seconds old),
 * and to what a chat that is not running waits on, which the server cannot see.
 * The same array when nothing changes.
 */
export function withLocalRunning<
	Chat extends {
		readonly id: string;
		readonly turnStatus?: string;
		readonly waitingOn?: ChatWaitingOn | null;
		readonly workedSince?: string | null;
	},
>(
	chats: readonly Chat[],
	entries: readonly LocalChatListEntry[] | null,
): readonly Chat[] {
	if (!entries?.length) return chats;
	const running = new Map(
		entries
			.filter((entry) => entry.complete && entry.state === "running")
			.map((entry) => [entry.id, entry.workedSince] as const),
	);
	const waiting = new Map(
		entries.flatMap((entry) =>
			entry.complete && entry.waitingOn && !entry.movedToCloud
				? [[entry.id, entry.waitingOn] as const]
				: [],
		),
	);
	if (!running.size && !waiting.size) return chats;
	let changed = false;
	const next = chats.map((chat) => {
		const waitingOn = waiting.get(chat.id);
		if (waitingOn && chat.turnStatus !== "running") {
			if (chat.waitingOn === waitingOn) return chat;
			changed = true;
			return { ...chat, waitingOn };
		}
		if (!running.has(chat.id)) return chat;
		// The computer's own start counts its wakes, which the server cannot see.
		const at = running.get(chat.id);
		const workedSince = at ? new Date(at).toISOString() : chat.workedSince;
		if (chat.turnStatus === "running" && workedSince === chat.workedSince)
			return chat;
		changed = true;
		return {
			...chat,
			turnStatus: "running" as const,
			...(workedSince ? { workedSince } : {}),
		};
	});
	return changed ? next : chats;
}
