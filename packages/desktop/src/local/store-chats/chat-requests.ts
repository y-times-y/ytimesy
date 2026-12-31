/**
 * The runner worker's answers to the page's store reads (phase 2): checks the
 * request the main process forwarded, then reads the store (chat-reads.ts).
 * With no store (flag off, store not open) every read says `off` and the page
 * reads the server. Never throws: a failed read is `off` too, so a broken
 * store can only make the page fall back, never fail to open a chat.
 */
import {
	isLocalProjectId,
	type LocalChatDetail,
	type LocalChatList,
	type LocalChatPage,
	type LocalChatSince,
	type LocalProjectEntry,
	type LocalProjectList,
	type LocalUsageRow,
} from "../../../../../src/domain/local-chat-reads.ts";
import {
	type IncomingAttachment,
	incomingAttachments,
} from "../../../../../src/domain/message-attachment.ts";
import type {
	SessionItem,
	UserMessageItem,
} from "../../../../../src/domain/session-item.ts";
import { localSideChatId } from "../../../../../src/domain/side-chat.ts";
import {
	listChats,
	readDetail,
	readPage,
	readSince,
	rememberView,
} from "./chat-reads.ts";
import type { ChatSearchIndex, SearchAnswer } from "./search-index.ts";
import type { ChatStore } from "./store.ts";
import {
	applySuperAgentChange,
	parseSuperAgentChange,
	SUPER_AGENT_OFF,
	type SuperAgentAnswer,
	type SuperAgentChange,
} from "./super-agent-requests.ts";

export type ChatsRequest =
	| { readonly op: "list" }
	| {
			readonly op: "page";
			readonly chatId: string;
			readonly turns?: number;
			readonly beforeId?: string;
	  }
	| {
			readonly op: "since";
			readonly chatId: string;
			readonly rev: number;
			readonly count: number;
	  }
	| {
			readonly op: "detail";
			readonly chatId: string;
			readonly itemId: string;
	  }
	| { readonly op: "blob"; readonly hash: string }
	| {
			/** The sidebar's text search over the messages held here: the query and the hits never leave this computer. */
			readonly op: "search";
			readonly query: string;
	  }
	| {
			/** A send to a chat on this computer (phase 2): started here at once, registered with the server in parallel. */
			readonly op: "send";
			readonly chatId: string;
			readonly text: string;
			readonly modelId: string;
			readonly variant?: string;
			readonly speed?: "fast";
			/** The page shows next message suggestions. */
			readonly suggest?: true;
			readonly clientTurnId: string;
			readonly messageId?: string;
			/** The first message of a new chat here (phase 3): its project and folder path. */
			readonly newChat?: {
				readonly projectId: string;
				readonly folder: string;
			};
			/** The chat this message's chat is the side chat of (sidePlacement). */
			readonly sideOf?: string;
			/** Files attached to the message (they become files on this computer). */
			readonly attachments?: readonly IncomingAttachment[];
			/**
			 * A coding agent's session this chat continues (set by the main process
			 * from the session it prepared, never from the page): brought into the
			 * chat's store before the message starts.
			 */
			readonly imported?: ImportedSessionPayload;
	  }
	| {
			/** The bulk import (from the app's own job, never the page): where each of these chats stands. */
			readonly op: "import-states";
			readonly ids: readonly string[];
	  }
	| {
			/** The bulk import: sessions listed as chats of their own, history to come. */
			readonly op: "import-stubs";
			readonly stubs: readonly BulkImportStub[];
	  }
	| ({
			/** The bulk import: a listed session's history. */
			readonly op: "import-history";
	  } & BulkImportHistory)
	| {
			/** The bulk import: the original of a listed session could not be read. */
			readonly op: "import-missing";
			readonly chatId: string;
	  }
	| {
			/** The automatic sync (from the app's own job, never the page): where each chat stands and whether it is untouched. */
			readonly op: "import-sync-info";
			readonly ids: readonly string[];
	  }
	| ({
			/** The automatic sync: an untouched chat read again from its grown original. */
			readonly op: "import-refresh";
	  } & BulkImportHistory & { readonly originalUpdatedAt: number })
	| ({
			/**
			 * "Import as new chat" (from the app's own handler, never the page): a
			 * second chat of a session whose own chat was continued here.
			 */
			readonly op: "import-copy";
			readonly sessionKey: string;
			readonly source: string;
			readonly folder: string;
			readonly originalUpdatedAt: number;
	  } & BulkImportHistory)
	| {
			/** The newest second chat of each session that has one, by session key. */
			readonly op: "import-copies";
	  }
	| {
			/**
			 * The chat's messages waiting on this computer behind a running turn.
			 * With `remove`, that message is taken out of the chat's queue first
			 * (the person's Remove): it never starts.
			 */
			readonly op: "queued";
			/** Handled by the runner, which holds the running turn (runner-worker.ts). */
			readonly change?: {
				readonly act: "send" | "edit";
				readonly messageId: string;
				readonly text?: string;
			};
			readonly chatId: string;
			readonly remove?: string;
	  }
	| {
			/**
			 * Stop for a chat whose turn runs on this computer alone (local-only
			 * chats): no server holds that turn, so the server's Stop cannot reach it.
			 * Answers whether such a turn was running and has been told to stop.
			 */
			readonly op: "stop";
			readonly chatId: string;
	  }
	| {
			/** The person types in a chat here (its Claude Code starts and waits), or put it away (`end`). The runner answers it. */
			readonly op: "ready";
			readonly chatId: string;
			readonly modelId?: string;
			readonly variant?: string;
			/** The folder of a new chat, which has sent nothing yet. */
			readonly newIn?: string;
			readonly end?: true;
	  }
	| {
			/** What a chat here waits to be woken for; `cancel` ends that one first. The runner answers it. */
			readonly op: "wakes";
			readonly chatId: string;
			readonly cancel?: string;
	  }
	| {
			/** The person's own title for a chat held here: answers the saved title, or null (kept as it was). */
			readonly op: "rename";
			readonly chatId: string;
			readonly title: string;
	  }
	| {
			/** Hides an imported chat nobody has continued (or brings it back): kept on this computer, never listed. */
			readonly op: "hide";
			readonly chatId: string;
			readonly hidden: boolean;
	  }
	| {
			/**
			 * Move to computer (local-only mode): the cloud chat is read as its owner,
			 * written here whole, and only then deleted in the cloud. Answered by the
			 * runner worker (it holds the identity), never by the store alone.
			 */
			readonly op: "move-to-computer";
			readonly chatId: string;
			/** The folder on this computer the chat works in. */
			readonly folder: string;
	  }
	| {
			/** The tokens of the chats this computer alone holds, per day and model (the Usage tab). */
			readonly op: "usage";
	  }
	| {
			/** The projects of this computer (local-only mode): folders the app holds as projects. */
			readonly op: "projects";
	  }
	| {
			/** Makes (or finds) the project of a folder this computer allows. */
			readonly op: "add-project";
			readonly folder: string;
			/** False: made by a chat's first message, so no Super agent comes with it. */
			readonly y2?: false;
	  }
	| {
			readonly op: "remove-project";
			readonly id: string;
	  }
	| {
			/** Gives a project its computer Y² or takes it away. */
			readonly op: "set-project-y2";
			readonly id: string;
			readonly on: boolean;
	  }
	| {
			/** Adds, changes, moves or removes one of a project's Super agents (src/domain/super-agents.ts). */
			readonly op: "super-agent";
			readonly change: SuperAgentChange;
	  }
	| {
			readonly op: "remember";
			readonly chatId: string;
			readonly projectId?: string;
			readonly fields?: Record<string, unknown>;
			readonly folder?: string;
			readonly branch?: string;
	  };

export type ImportedSessionPayload = {
	readonly items: readonly SessionItem[];
	readonly messages: readonly unknown[];
	readonly title: string | null;
	readonly source: string;
	readonly folder: string;
};

export type BulkImportStub = {
	readonly chatId: string;
	readonly sessionKey: string;
	readonly title: string | null;
	readonly source: string;
	readonly folder: string;
	readonly originalUpdatedAt: number;
};

/** A model name from a session's source: short text, or nothing (never a guess). */
function modelField(value: unknown): { model?: string } {
	if (typeof value !== "string") return {};
	const model = value.trim();
	return model && model.length <= 120 ? { model } : {};
}

export type BulkImportHistory = {
	readonly chatId: string;
	readonly turnId: string;
	/** The session's model as its source names it, when it does. */
	readonly model?: string;
	readonly items: readonly SessionItem[];
	readonly messages: readonly unknown[];
	readonly title: string | null;
	/** The moment the read of this history began. */
	readonly readAt?: number;
};

/** The moment a history was read: a number, or nothing. */
function readAtField(value: unknown): { readAt?: number } {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? { readAt: value }
		: {};
}

const OFF = { local: false, reason: "off" } as const;
/** The longest search query taken. */
export const SEARCH_QUERY_MAX = 200;
const NO_SEARCH: SearchAnswer = {
	hits: [],
	indexing: false,
	indexed: 0,
	total: 0,
};

const id = (value: unknown, max = 200) =>
	typeof value === "string" && value.length > 0 && value.length <= max
		? value
		: null;
const count = (value: unknown, min: number, max: number) =>
	typeof value === "number" &&
	Number.isInteger(value) &&
	value >= min &&
	value <= max
		? value
		: null;

/** A request from the page, checked: null when it is not one of ours. */
export function parseChatsRequest(value: unknown): ChatsRequest | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	switch (raw.op) {
		case "list":
			return { op: "list" };
		case "page": {
			const chatId = id(raw.chatId);
			if (!chatId) return null;
			const turns =
				raw.turns === undefined ? undefined : count(raw.turns, 1, 100);
			if (turns === null) return null;
			const beforeId =
				raw.beforeId === undefined ? undefined : id(raw.beforeId, 500);
			if (beforeId === null) return null;
			return {
				op: "page",
				chatId,
				...(turns !== undefined ? { turns } : {}),
				...(beforeId !== undefined ? { beforeId } : {}),
			};
		}
		case "since": {
			const chatId = id(raw.chatId);
			const rev = count(raw.rev, 0, Number.MAX_SAFE_INTEGER);
			const total = count(raw.count, 0, Number.MAX_SAFE_INTEGER);
			if (!chatId || rev === null || total === null) return null;
			return { op: "since", chatId, rev, count: total };
		}
		case "detail": {
			const chatId = id(raw.chatId);
			const itemId = id(raw.itemId, 500);
			return chatId && itemId ? { op: "detail", chatId, itemId } : null;
		}
		case "send": {
			const uuid =
				/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
			const chatId = id(raw.chatId);
			const clientTurnId = id(raw.clientTurnId, 64);
			const messageId =
				raw.messageId === undefined ? undefined : id(raw.messageId, 64);
			if (
				!chatId ||
				!uuid.test(chatId) ||
				!clientTurnId ||
				!uuid.test(clientTurnId) ||
				messageId === null ||
				(messageId !== undefined && !uuid.test(messageId))
			)
				return null;
			const text = typeof raw.text === "string" ? raw.text : "";
			const modelId = id(raw.modelId, 600);
			const variant =
				typeof raw.variant === "string" ? raw.variant.slice(0, 64) : undefined;
			const speed = raw.speed === "fast" ? ("fast" as const) : undefined;
			if (!text.trim() || text.length > 200_000 || !modelId) return null;
			let newChat: { projectId: string; folder: string } | undefined;
			if (raw.newChat !== undefined) {
				const open = raw.newChat as { projectId?: unknown; folder?: unknown };
				const projectId = id(open?.projectId, 64);
				const folder = id(open?.folder, 1024);
				// A project of the server (a uuid) or of this computer (`local-` and 16 hex digits).
				if (
					!projectId ||
					!(uuid.test(projectId) || isLocalProjectId(projectId)) ||
					!folder
				)
					return null;
				newChat = { projectId, folder };
			}
			let sideOf: string | undefined;
			if (raw.sideOf !== undefined) {
				const main = id(raw.sideOf);
				// The one side chat a chat has, never a chat of the page's choosing.
				if (!main || !uuid.test(main) || localSideChatId(main) !== chatId)
					return null;
				sideOf = main;
			}
			let attachments: IncomingAttachment[] | undefined;
			if (raw.attachments !== undefined) {
				const parsed = incomingAttachments.safeParse(raw.attachments);
				if (!parsed.success) return null;
				if (parsed.data.length) attachments = parsed.data;
			}
			let imported: ImportedSessionPayload | undefined;
			if (raw.imported !== undefined) {
				const value = raw.imported as Partial<ImportedSessionPayload> | null;
				if (
					!value ||
					!Array.isArray(value.items) ||
					!Array.isArray(value.messages) ||
					typeof value.source !== "string" ||
					typeof value.folder !== "string"
				)
					return null;
				imported = {
					items: value.items,
					messages: value.messages,
					title: typeof value.title === "string" ? value.title : null,
					source: value.source,
					folder: value.folder,
				};
			}
			return {
				op: "send",
				chatId,
				...(imported ? { imported } : {}),
				text,
				modelId,
				...(variant ? { variant } : {}),
				...(speed ? { speed } : {}),
				...(raw.suggest === true ? { suggest: true as const } : {}),
				clientTurnId,
				...(messageId ? { messageId } : {}),
				...(newChat ? { newChat } : {}),
				...(sideOf ? { sideOf } : {}),
				...(attachments ? { attachments } : {}),
			};
		}
		case "queued": {
			const chatId = id(raw.chatId);
			const remove = id(raw.remove);
			const given = raw.change as Record<string, unknown> | undefined;
			const messageId = id(given?.messageId);
			const text = id(given?.text, 200_000);
			const change =
				messageId &&
				(given?.act === "send" || (given?.act === "edit" && text?.trim()))
					? {
							act: given.act as "send" | "edit",
							messageId,
							...(text ? { text } : {}),
						}
					: null;
			return chatId
				? {
						op: "queued",
						chatId,
						...(remove ? { remove } : {}),
						...(change ? { change } : {}),
					}
				: null;
		}
		case "stop": {
			const chatId = id(raw.chatId);
			return chatId ? { op: "stop", chatId } : null;
		}
		case "ready": {
			const chatId = id(raw.chatId);
			const modelId = id(raw.modelId);
			const variant = id(raw.variant, 40);
			const newIn = id(raw.newIn, 4096);
			if (!chatId || (!modelId && raw.end !== true)) return null;
			return {
				op: "ready",
				chatId,
				...(modelId ? { modelId } : {}),
				...(variant ? { variant } : {}),
				...(newIn ? { newIn } : {}),
				...(raw.end === true ? { end: true as const } : {}),
			};
		}
		case "wakes": {
			const chatId = id(raw.chatId);
			const cancel = id(raw.cancel);
			return chatId
				? { op: "wakes", chatId, ...(cancel ? { cancel } : {}) }
				: null;
		}
		case "import-states": {
			if (!Array.isArray(raw.ids) || raw.ids.length > 1000) return null;
			const ids = raw.ids.map((value) => id(value, 64));
			return ids.every((value): value is string => value !== null)
				? { op: "import-states", ids }
				: null;
		}
		case "import-stubs": {
			if (!Array.isArray(raw.stubs) || raw.stubs.length > 200) return null;
			const stubs: BulkImportStub[] = [];
			for (const value of raw.stubs) {
				const stub = (value ?? {}) as Record<string, unknown>;
				const chatId = id(stub.chatId, 64);
				const sessionKey = id(stub.sessionKey, 64);
				if (
					!chatId ||
					!sessionKey ||
					typeof stub.source !== "string" ||
					typeof stub.folder !== "string" ||
					typeof stub.originalUpdatedAt !== "number"
				)
					return null;
				stubs.push({
					chatId,
					sessionKey,
					title: typeof stub.title === "string" ? stub.title : null,
					source: stub.source,
					folder: stub.folder,
					originalUpdatedAt: stub.originalUpdatedAt,
				});
			}
			return { op: "import-stubs", stubs };
		}
		case "import-history": {
			const chatId = id(raw.chatId, 64);
			const turnId = id(raw.turnId, 64);
			if (
				!chatId ||
				!turnId ||
				!Array.isArray(raw.items) ||
				!Array.isArray(raw.messages)
			)
				return null;
			return {
				op: "import-history",
				chatId,
				turnId,
				items: raw.items as SessionItem[],
				messages: raw.messages,
				title: typeof raw.title === "string" ? raw.title : null,
				...modelField(raw.model),
				...readAtField(raw.readAt),
			};
		}
		case "import-missing": {
			const chatId = id(raw.chatId, 64);
			return chatId ? { op: "import-missing", chatId } : null;
		}
		case "import-sync-info": {
			if (!Array.isArray(raw.ids) || raw.ids.length > 1000) return null;
			const ids = raw.ids.map((value) => id(value, 64));
			return ids.every((value): value is string => value !== null)
				? { op: "import-sync-info", ids }
				: null;
		}
		case "import-copies":
			return { op: "import-copies" };
		case "import-copy": {
			const chatId = id(raw.chatId, 64);
			const turnId = id(raw.turnId, 64);
			const sessionKey = id(raw.sessionKey, 64);
			if (
				!chatId ||
				!turnId ||
				!sessionKey ||
				!Array.isArray(raw.items) ||
				!Array.isArray(raw.messages) ||
				typeof raw.source !== "string" ||
				typeof raw.folder !== "string" ||
				typeof raw.originalUpdatedAt !== "number"
			)
				return null;
			return {
				op: "import-copy",
				chatId,
				sessionKey,
				turnId,
				items: raw.items as SessionItem[],
				messages: raw.messages,
				title: typeof raw.title === "string" ? raw.title : null,
				...modelField(raw.model),
				...readAtField(raw.readAt),
				source: raw.source,
				folder: raw.folder,
				originalUpdatedAt: raw.originalUpdatedAt,
			};
		}
		case "import-refresh": {
			const chatId = id(raw.chatId, 64);
			const turnId = id(raw.turnId, 64);
			if (
				!chatId ||
				!turnId ||
				!Array.isArray(raw.items) ||
				!Array.isArray(raw.messages) ||
				typeof raw.originalUpdatedAt !== "number"
			)
				return null;
			return {
				op: "import-refresh",
				chatId,
				turnId,
				items: raw.items as SessionItem[],
				messages: raw.messages,
				title: typeof raw.title === "string" ? raw.title : null,
				...modelField(raw.model),
				...readAtField(raw.readAt),
				originalUpdatedAt: raw.originalUpdatedAt,
			};
		}
		case "search": {
			// Short, text only: it is typed into a one-line field.
			const query = typeof raw.query === "string" ? raw.query.trim() : "";
			return query.length > 0 && query.length <= SEARCH_QUERY_MAX
				? { op: "search", query }
				: null;
		}
		case "blob":
			return typeof raw.hash === "string" && /^[0-9a-f]{64}$/.test(raw.hash)
				? { op: "blob", hash: raw.hash }
				: null;
		case "rename": {
			const chatId = id(raw.chatId);
			return chatId && typeof raw.title === "string"
				? { op: "rename", chatId, title: raw.title }
				: null;
		}
		case "hide": {
			const chatId = id(raw.chatId);
			return chatId
				? { op: "hide", chatId, hidden: raw.hidden !== false }
				: null;
		}
		case "move-to-computer": {
			const chatId = id(raw.chatId, 64);
			const folder = id(raw.folder, 4096);
			return chatId && folder
				? { op: "move-to-computer", chatId, folder }
				: null;
		}
		case "usage":
			return { op: "usage" };
		case "projects":
			return { op: "projects" };
		case "add-project": {
			const folder = id(raw.folder, 4096);
			return folder
				? {
						op: "add-project",
						folder,
						...(raw.y2 === false ? { y2: false as const } : {}),
					}
				: null;
		}
		case "remove-project": {
			const projectId = id(raw.id, 64);
			return projectId ? { op: "remove-project", id: projectId } : null;
		}
		case "set-project-y2": {
			const projectId = id(raw.id, 64);
			return projectId && typeof raw.on === "boolean"
				? { op: "set-project-y2", id: projectId, on: raw.on }
				: null;
		}
		case "super-agent": {
			const change = parseSuperAgentChange(raw.change);
			return change ? { op: "super-agent", change } : null;
		}
		case "remember": {
			const chatId = id(raw.chatId);
			if (!chatId) return null;
			const fields =
				raw.fields &&
				typeof raw.fields === "object" &&
				!Array.isArray(raw.fields)
					? (raw.fields as Record<string, unknown>)
					: undefined;
			// Display fields only: bounded, so a page cannot fill the store.
			if (fields && JSON.stringify(fields).length > 64_000) return null;
			const folder =
				typeof raw.folder === "string" ? raw.folder.slice(0, 1000) : undefined;
			const branch =
				typeof raw.branch === "string" ? raw.branch.slice(0, 500) : undefined;
			const projectId =
				typeof raw.projectId === "string" && raw.projectId.length <= 100
					? raw.projectId
					: undefined;
			return {
				op: "remember",
				chatId,
				...(projectId ? { projectId } : {}),
				...(fields ? { fields } : {}),
				...(folder ? { folder } : {}),
				...(branch ? { branch } : {}),
			};
		}
		default:
			return null;
	}
}

/** The chat's waiting messages as the page shows them: user messages marked queued, oldest first (what the server's queue read returns). */
export function queuedItems(
	store: ChatStore,
	chatId: string,
): UserMessageItem[] {
	return store.queueList(chatId).map(
		(entry) =>
			({
				kind: "userMessage",
				id: entry.messageId,
				text: entry.text,
				queued: true,
				// This app takes Send now and Edit on it (an older one says nothing).
				changeable: true,
				...(entry.released ? { released: true } : {}),
				...(entry.attachments?.length
					? {
							attachments: entry.attachments.map((file) => ({
								id: file.id,
								name: file.name,
								mediaType: file.mediaType,
								size: file.size,
								...(file.lines !== undefined ? { lines: file.lines } : {}),
								...(file.peek !== undefined ? { peek: file.peek } : {}),
							})),
						}
					: {}),
				timing: { startedAt: entry.queuedAt },
			}) as unknown as UserMessageItem,
	);
}

export function answerChatsRequest(
	store: ChatStore | null,
	request: ChatsRequest,
	/** The folders this computer allows (the list resolves the server's opaque ids with them). */
	folders?: readonly string[],
	/** The text index over this store's messages (search-index.ts), when the worker has one. */
	searchIndex?: ChatSearchIndex | null,
):
	| SearchAnswer
	| LocalChatList
	| LocalProjectList
	| { readonly rows: readonly LocalUsageRow[] }
	| LocalProjectEntry
	| LocalChatPage
	| LocalChatSince
	| LocalChatDetail
	| Uint8Array
	| readonly UserMessageItem[]
	| null
	| boolean
	| number
	| Record<string, string>
	| Record<
			string,
			{
				state: "pending" | "missing" | "ready";
				originalUpdatedAt: number;
				untouched: boolean;
			}
	  >
	| ReturnType<ChatStore["importCopies"]>
	| SuperAgentAnswer
	| readonly string[]
	| string {
	if (!store) {
		if (request.op === "search") return NO_SEARCH;
		if (request.op === "queued") return [];
		if (request.op === "list") return { available: false };
		if (request.op === "blob") return null;
		if (
			request.op === "remember" ||
			request.op === "hide" ||
			request.op === "ready"
		)
			return false;
		if (request.op === "rename") return null;
		if (request.op === "usage") return { rows: [] };
		if (request.op === "projects") return { projects: [] };
		if (request.op === "add-project") return null;
		if (request.op === "remove-project" || request.op === "set-project-y2")
			return false;
		if (request.op === "super-agent") return SUPER_AGENT_OFF;
		return OFF;
	}
	try {
		switch (request.op) {
			case "list":
				return listChats(store, folders);
			case "page":
				return readPage(store, request);
			case "since":
				return readSince(store, request);
			case "detail":
				return readDetail(store, request);
			case "search":
				return searchIndex ? searchIndex.search(request.query) : NO_SEARCH;
			case "blob": {
				const bytes = store.blob(request.hash);
				return bytes ? new Uint8Array(bytes) : null;
			}
			case "remember":
				return rememberView(store, request);
			case "hide":
				return store.hideChat(request.chatId, request.hidden);
			case "rename":
				return store.renameChat(request.chatId, request.title);
			case "move-to-computer":
				// Needs this computer's identity: the runner worker answers it, never the store alone.
				return null;
			case "usage":
				return { rows: store.localOnlyUsage() };
			case "projects":
				return {
					projects: store.localProjects().map((project) => ({
						id: project.id,
						name: project.name,
						folder: project.folder,
						y2: project.y2,
						y2ChatId: project.y2ChatId,
						superAgents: project.superAgents,
						archivedSuperAgents: project.archivedSuperAgents,
					})),
				};
			case "add-project": {
				const project = store.addLocalProject(
					request.folder,
					request.y2 === false ? { y2: false } : {},
				);
				return {
					id: project.id,
					name: project.name,
					folder: project.folder,
					y2: project.y2,
					y2ChatId: project.y2ChatId,
					superAgents: project.superAgents,
					archivedSuperAgents: project.archivedSuperAgents,
				};
			}
			case "remove-project":
				return store.removeLocalProject(request.id);
			case "set-project-y2":
				return store.setLocalProjectY2(request.id, request.on);
			case "super-agent":
				return applySuperAgentChange(store, request.change);
			case "queued": {
				// Only a message of this chat's own queue: an id from elsewhere removes nothing.
				const taken = request.remove;
				if (
					taken &&
					store
						.queueList(request.chatId)
						.some((entry) => entry.messageId === taken)
				)
					store.queueRemove(taken);
				return queuedItems(store, request.chatId);
			}
			case "import-states":
				return store.importStates(request.ids);
			case "import-stubs":
				return store.importStubs(request.stubs);
			case "import-history": {
				const { op: _op, ...input } = request;
				return store.hydrateImport(input);
			}
			case "import-missing":
				store.markImportMissing(request.chatId);
				return true;
			case "import-sync-info":
				return store.importSyncInfo(request.ids);
			case "import-refresh": {
				const { op: _op, ...input } = request;
				return store.refreshImport(input);
			}
			case "import-copy": {
				const { op: _op, ...input } = request;
				return store.importCopy(input);
			}
			case "import-copies":
				return store.importCopies();
			default:
				// Not a store read (a send is the runner's, not the store's).
				return OFF;
		}
	} catch {
		// The store could not answer (a record failed its tag, the file is busy): the page reads the server.
		if (request.op === "search") return NO_SEARCH;
		if (request.op === "queued") return [];
		if (request.op === "list") return { available: false };
		if (request.op === "blob") return null;
		if (
			request.op === "remember" ||
			request.op === "hide" ||
			request.op === "ready"
		)
			return false;
		if (request.op === "rename") return null;
		if (request.op === "usage") return { rows: [] };
		if (request.op === "projects") return { projects: [] };
		if (request.op === "add-project") return null;
		if (request.op === "remove-project" || request.op === "set-project-y2")
			return false;
		if (request.op === "super-agent") return SUPER_AGENT_OFF;
		return OFF;
	}
}

/**
 * Where a side chat works: in the folder of the chat it is beside. Null when
 * this computer does not hold that chat (any more), or it is a side chat itself.
 */
export function sidePlacement(
	store: ChatStore,
	parentId: string,
): { projectId: string; folder: string; sideOf: string } | null {
	const main = store.chatInfo(parentId);
	const folder = main?.meta?.folder ?? store.localY2Project(parentId)?.folder;
	if (!main || !folder || main.meta?.movedToCloud || main.meta?.sideOf)
		return null;
	return {
		projectId: main.meta?.placedProject ?? main.meta?.projectId ?? "local",
		folder,
		sideOf: parentId,
	};
}
