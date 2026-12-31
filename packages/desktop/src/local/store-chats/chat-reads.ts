/**
 * The page's reads over the local store (docs/design/local-first-chats.md,
 * phase 2). Same page and delta semantics as the server's reads
 * (agentSessionPageForOwner, transcriptDeltaForOwner): the page rules are the
 * shared domain functions (transcript-page.ts), the item cuts are
 * page-item-diet.ts, and the answers are the shapes session-delta.ts defines,
 * so the page's data layer does not change.
 *
 * A chat is read locally only when this computer holds all of it: the copy
 * begins at the chat's first item and no local write failed. Otherwise the
 * answer is `local: false` and the page reads the server, as before.
 */

import type { OpenCommands } from "../../../../../src/domain/background-command.ts";
import {
	childTaskPublicItems,
	isInternalChildTaskMessage,
} from "../../../../../src/domain/child-task-activity.ts";
import { isOpaqueFolderId } from "../../../../../src/domain/content-home.ts";
import type {
	LocalChatDetail,
	LocalChatList,
	LocalChatListEntry,
	LocalChatMiss,
	LocalChatPage,
	LocalChatSince,
	LocalViewNote,
} from "../../../../../src/domain/local-chat-reads.ts";
import { localChatListedModel } from "../../../../../src/domain/local-chat-reads.ts";
import { pageItem } from "../../../../../src/domain/page-item-diet.ts";
import type { SessionDeltaChange } from "../../../../../src/domain/session-delta.ts";
import {
	type SessionItem,
	type SessionTurnStatus,
	sessionItemsFromUnknown,
} from "../../../../../src/domain/session-item.ts";
import {
	type ChatWaitingOn,
	chatWaitingOn,
} from "../../../../../src/domain/sidebar-chats.ts";
import {
	OPEN_PAGE_FALLBACK_TURNS,
	OPEN_PAGE_MIN_ITEMS,
	OPEN_PAGE_MIN_TURNS,
	OPEN_PAGE_TURNS,
	TRANSCRIPT_PAGE_TURNS,
	transcriptPageBefore,
} from "../../../../../src/domain/transcript-page.ts";
import { folderKey, folderSpellings } from "../folder-key.ts";
import type { ChatInfo, ChatStore } from "./store.ts";

/** The rows before a delta's first change that can anchor the browser's merge (agent-session-delta.ts). */
const ANCHOR_ROWS = 4;
/** What runs in the chat, for a page or a delta of it. */
function openCommandsOf(store: ChatStore, chatId: string): OpenCommands {
	const { at, running } = store.openCommands(chatId);
	return { at, running };
}

/** First window of items decrypted for a page: a long chat is never read whole for its last turns. */
const FIRST_WINDOW = 120;

const MISS_ABSENT: LocalChatMiss = { local: false, reason: "absent" };
const MISS_INCOMPLETE: LocalChatMiss = { local: false, reason: "incomplete" };
const MISS_MOVED: LocalChatMiss = { local: false, reason: "moved" };

/** Whether the page may read this chat from the store. */
export function isComplete(info: ChatInfo) {
	return info.fromStart && !info.incomplete && !info.meta?.movedToCloud;
}

/** Why a chat is not read here: moved to the cloud, or not held whole. */
function missFor(info: ChatInfo): LocalChatMiss {
	return info.meta?.movedToCloud ? MISS_MOVED : MISS_INCOMPLETE;
}

/** The chat row's status as the page's `turnStatus` (agent_session.turn_status). */
export function turnStatusOf(info: ChatInfo): SessionTurnStatus {
	// `interrupted` is what an earlier build left after a crash: nothing runs.
	if (info.state === "running") return "running";
	if (info.state === "failed") return "failed";
	return info.itemCount > 0 ? "completed" : "idle";
}

/** The newest rows that can hold the card a chat ended on. */
const WAITING_ROWS = 12;
/** A chat untouched this long asks for nothing new: its rows are not decrypted for the list. */
const WAITING_AGE_MS = 7 * 24 * 60 * 60_000;
/** What each chat waits on at a revision: the list is read often, its rows rarely change. */
const waitingAt = new WeakMap<
	ChatStore,
	Map<string, { readonly rev: number; readonly on: ChatWaitingOn | null }>
>();

/** The card a chat ended on that waits for the person (a failure is in its state already). */
function waitingOnOf(store: ChatStore, info: ChatInfo): ChatWaitingOn | null {
	const status = turnStatusOf(info);
	if (status !== "completed" || !isComplete(info)) return null;
	if (Date.now() - info.updatedAt > WAITING_AGE_MS) return null;
	const known = waitingAt.get(store) ?? new Map();
	waitingAt.set(store, known);
	const held = known.get(info.id);
	if (held?.rev === info.itemsRev) return held.on;
	const rows = store.itemsRange(
		info.id,
		Math.max(0, info.itemCount - WAITING_ROWS),
		info.itemCount,
	);
	const on = chatWaitingOn(
		rows.map((row) => row.item),
		status,
	);
	known.set(info.id, { rev: info.itemsRev, on });
	return on;
}

function waitingFields(store: ChatStore, info: ChatInfo) {
	const waitingOn = waitingOnOf(store, info);
	return waitingOn ? { waitingOn } : {};
}

function viewOf(item: SessionItem[]) {
	return childTaskPublicItems(sessionItemsFromUnknown(item));
}

function stringField(value: unknown) {
	return typeof value === "string" ? value : undefined;
}

/**
 * `folders`: the folders this computer allows. The server holds an opaque id
 * for each chat's folder, never the path; the list gives the page the ids it
 * can resolve here, so a chat shows its folder's name.
 */
export function listChats(
	store: ChatStore,
	folders?: readonly string[],
): LocalChatList {
	const known: Record<string, string> = {};
	// Each folder under every spelling the picker may have given when a chat
	// was made in it: the id is made from one exact spelling.
	for (const folder of folders ?? [])
		for (const spelling of folderSpellings(folder))
			known[store.folderId(spelling)] ??= folder;
	// The projects of this computer (local-only mode): a chat with no project of
	// the server's belongs to the one whose folder it works in.
	const localProjects = store.localProjects();
	const projectOfFolder = new Map(
		localProjects.map((project) => [folderKey(project.folder), project.id]),
	);
	// The computer's Super agents of each project that has them (a chat id each).
	const y2Of = new Map(
		localProjects
			.filter((project) => project.y2)
			.flatMap((project) =>
				project.superAgents.map((agent) => [agent.id, project] as const),
			),
	);
	const agentOf = new Map(
		localProjects.flatMap((project) =>
			project.superAgents.map((agent) => [agent.id, agent] as const),
		),
	);
	const agentFields = (chatId: string) => {
		const agent = agentOf.get(chatId);
		return {
			...(agent?.name ? { superAgentName: agent.name } : {}),
			...(agent?.role ? { superAgentRole: agent.role } : {}),
		};
	};
	// A removed Super agent's chat is never listed again.
	const removed = store.removedSuperAgentIds();
	const homeOf = (info: ChatInfo) => {
		const y2 = y2Of.get(info.id);
		if (y2) return y2.id;
		const ofFolder =
			projectOfFolder.size && info.meta?.folder
				? projectOfFolder.get(folderKey(info.meta.folder))
				: undefined;
		// A chat that ran here alone belongs to its folder's project: the server
		// holds no record of it, only maybe the empty draft row a page made under
		// the project selected then (which `projectId` notes).
		if (info.meta?.localOnly && ofFolder) return ofFolder;
		return info.meta?.projectId ?? ofFolder;
	};
	// Helper chats are not threads: they are listed apart, for the agent panel.
	const helperRecords = store.allHelpers();
	const helperIds = new Set(helperRecords.map((record) => record.id));
	const allInfos = store.chatInfos().filter((info) => !info.meta?.hiddenAt);
	const infos = allInfos.filter(
		(info) =>
			!helperIds.has(info.id) && !removed.has(info.id) && !info.meta?.sideOf,
	);
	const helperUpdated = new Map(
		allInfos.map((info) => [info.id, info.updatedAt]),
	);
	const held = new Set(infos.map((info) => info.id));
	// A Y² that has not run yet has no chat row: it is listed from its project, so it opens and takes its first message.
	const unrun = [...y2Of.entries()]
		.filter(([chatId]) => !held.has(chatId))
		.map(
			([chatId, project]): LocalChatListEntry => ({
				id: chatId,
				title: agentOf.get(chatId)?.name ?? project.name,
				folder: project.folder,
				projectId: project.id,
				role: "y2",
				...agentFields(chatId),
				localOnly: true,
				state: "idle",
				updatedAt: project.createdAt,
				itemsRev: 0,
				complete: true,
			}),
		);
	return {
		available: true,
		...(helperRecords.length
			? {
					helpers: helperRecords.map((record) => {
						const folder = allInfos.find((info) => info.id === record.rootId)
							?.meta?.folder;
						return {
							id: record.id,
							parentId: record.parentId,
							rootId: record.rootId,
							role: record.role,
							title: record.title,
							taskState: record.taskState,
							...(record.waitingFor ? { waitingFor: record.waitingFor } : {}),
							...(record.listedModelId
								? { modelId: record.listedModelId }
								: {}),
							...(record.budget?.reasoning
								? { reasoning: record.budget.reasoning }
								: {}),
							interrupted: record.interrupted === true,
							updatedAt:
								helperUpdated.get(record.id) ?? Date.parse(record.updatedAt),
							...(folder ? { folder } : {}),
						};
					}),
				}
			: {}),
		...(folders ? { folders: known } : {}),
		// A hidden import stays in the store but is never listed.
		chats: [
			...infos.map((info) => ({
				...waitingFields(store, info),
				id: info.id,
				title: info.title,
				...(y2Of.has(info.id)
					? { role: "y2" as const, ...agentFields(info.id) }
					: {}),
				...(info.meta?.folder ? { folder: info.meta.folder } : {}),
				...(info.meta?.branch ? { branch: info.meta.branch } : {}),
				...(homeOf(info) ? { projectId: homeOf(info) } : {}),
				// Only a model the session's source named: nothing is guessed for a row.
				...(localChatListedModel(info.meta)
					? { model: localChatListedModel(info.meta) as string }
					: {}),
				// Once moved, the server holds the chat: it is not a local-only chat any more.
				...(info.meta?.movedToCloud
					? { movedToCloud: true as const }
					: info.meta?.localOnly
						? { localOnly: true as const }
						: {}),
				...(info.meta?.userTitle ? { named: true as const } : {}),
				state: info.state,
				...(info.state === "running" && info.workStartedAt
					? { workedSince: info.workStartedAt }
					: {}),
				updatedAt: info.updatedAt,
				itemsRev: info.itemsRev,
				complete: isComplete(info),
				...(info.meta?.bulkImport && info.meta.importedFrom
					? {
							imported: {
								from: info.meta.importedFrom,
								originalUpdatedAt: info.meta.bulkImport.originalUpdatedAt,
								...(info.meta.bulkImport.history
									? { history: info.meta.bulkImport.history }
									: {}),
							},
						}
					: {}),
			})),
			...unrun,
		],
	};
}

/**
 * The page that ends before `end` (the whole chat by default): its last
 * `turns` turns. Only a window of the newest items is decrypted, widened while
 * the page reaches the window's start.
 */
function pageAt(
	store: ChatStore,
	chatId: string,
	end: number,
	turns: number,
): { items: SessionItem[]; hasOlderItems: boolean } {
	let width = FIRST_WINDOW;
	for (;;) {
		const start = Math.max(0, end - width);
		const window = store.itemsRange(chatId, start, end).map((row) => row.item);
		const page = transcriptPageBefore(window, window.length, turns);
		// A page that reached the window's first item may continue before it.
		if (start > 0 && page.items.length >= window.length) {
			width *= 4;
			continue;
		}
		return {
			items: page.items.map((item) => pageItem(item, chatId)),
			hasOlderItems: start > 0 ? true : page.hasOlderItems,
		};
	}
}

/**
 * The page a chat opens on (`beforeId` absent: openPageForOwner's rules,
 * the last OPEN_PAGE_TURNS turns, widened once for short turns) or the page
 * before the item `beforeId` (TRANSCRIPT_PAGE_TURNS turns).
 */
export function readPage(
	store: ChatStore,
	input: { chatId: string; turns?: number; beforeId?: string },
): LocalChatPage {
	const info = store.chatInfo(input.chatId);
	if (!info) {
		// The computer Y² of a project, before its first message: an empty chat of this computer.
		const y2 = store.localY2Project(input.chatId);
		if (!y2) return MISS_ABSENT;
		return {
			local: true,
			chatId: input.chatId,
			items: [],
			hasOlderItems: false,
			pageFound: true,
			token: { rev: 0, count: 0 },
			turnStatus: "idle",
			fields: null,
			folder: y2.folder,
		};
	}
	if (!isComplete(info)) return missFor(info);
	// The token first: the page is then at least as new as the token.
	const token = { rev: info.itemsRev, count: info.itemCount };
	let end = info.itemCount;
	if (input.beforeId !== undefined) {
		const at = store.positionOfItem(input.chatId, input.beforeId);
		if (at === null)
			return {
				local: true,
				chatId: input.chatId,
				items: [],
				hasOlderItems: false,
				pageFound: false,
				token,
				turnStatus: turnStatusOf(info),
				fields: info.meta?.fields ?? null,
			};
		end = at;
	}
	let page: { items: SessionItem[]; hasOlderItems: boolean };
	if (input.beforeId !== undefined)
		page = pageAt(
			store,
			input.chatId,
			end,
			input.turns ?? TRANSCRIPT_PAGE_TURNS,
		);
	else {
		const asked = Math.max(input.turns ?? OPEN_PAGE_TURNS, OPEN_PAGE_MIN_TURNS);
		page = pageAt(store, input.chatId, end, asked);
		if (
			asked < OPEN_PAGE_FALLBACK_TURNS &&
			page.hasOlderItems &&
			page.items.length < OPEN_PAGE_MIN_ITEMS
		)
			page = pageAt(store, input.chatId, end, OPEN_PAGE_FALLBACK_TURNS);
	}
	return {
		local: true,
		chatId: input.chatId,
		items: viewOf(page.items),
		hasOlderItems: page.hasOlderItems,
		pageFound: true,
		token,
		turnStatus: turnStatusOf(info),
		fields: info.meta?.fields ?? null,
		...(info.meta?.folder ? { folder: info.meta.folder } : {}),
		...(info.meta?.branch ? { branch: info.meta.branch } : {}),
		openCommands: openCommandsOf(store, input.chatId),
	};
}

/**
 * What changed since the page's token (`rev`, `count`): the transcript from the
 * first row written after `rev` (and from the end, if the transcript shrank),
 * with the item before it that the page already shows. `change` is undefined
 * when the rows do not tell where the tail attaches (the page then reads the
 * chat whole), null when nothing changed.
 */
export function readSince(
	store: ChatStore,
	input: { chatId: string; rev: number; count: number },
): LocalChatSince {
	const info = store.chatInfo(input.chatId);
	if (!info) {
		// A Y² that has not run yet has nothing new.
		if (!store.localY2Project(input.chatId)) return MISS_ABSENT;
		return {
			local: true,
			token: { rev: 0, count: 0 },
			turnStatus: "idle",
			change: null,
			fields: null,
		};
	}
	if (!isComplete(info)) return missFor(info);
	const token = { rev: info.itemsRev, count: info.itemCount };
	const base = {
		local: true as const,
		token,
		turnStatus: turnStatusOf(info),
		fields: info.meta?.fields ?? null,
		...(info.meta?.branch ? { branch: info.meta.branch } : {}),
		openCommands: openCommandsOf(store, input.chatId),
	};
	// A token from another source (a server read) or from the future is not ours.
	if (info.itemsRev < input.rev) return { ...base, change: undefined };
	const changed = store.firstChangedAfter(input.chatId, input.rev);
	const count = info.itemCount;
	const from =
		count < input.count ? Math.min(changed ?? count, count) : changed;
	if (from === null) return { ...base, change: null };
	const tail = viewOf(
		store
			.itemsRange(input.chatId, from, count)
			.map((row) => pageItem(row.item, input.chatId)),
	);
	const before = store
		.itemsRange(input.chatId, Math.max(0, from - ANCHOR_ROWS), from)
		.reverse();
	let anchorId: string | null | undefined;
	for (const row of before) {
		const item = row.item;
		if (
			item.kind === "agentMessage" &&
			isInternalChildTaskMessage(
				typeof (item as { text?: unknown }).text === "string"
					? (item as { text: string }).text
					: "",
			)
		)
			continue;
		anchorId = String(item.id);
		break;
	}
	if (anchorId === undefined)
		anchorId = before.length === from ? null : undefined;
	if (anchorId === undefined) return { ...base, change: undefined };
	const change: SessionDeltaChange = { anchorId, tail };
	return { ...base, change };
}

/** One tool call or canvas whole, as JSON text (the page read cut it). */
export function readDetail(
	store: ChatStore,
	input: { chatId: string; itemId: string },
): LocalChatDetail {
	const info = store.chatInfo(input.chatId);
	if (!info) return MISS_ABSENT;
	if (!isComplete(info)) return missFor(info);
	const item = store.itemDetail(input.chatId, input.itemId);
	return {
		local: true,
		json: item === null ? null : JSON.stringify(item),
	};
}

/** What the page read from the server about a chat the store holds (display fields only). */
export function rememberView(store: ChatStore, note: LocalViewNote) {
	const info = store.chatInfo(note.chatId);
	if (!info) return false;
	// The server's opaque folder id is not a folder: the real one stays.
	const reported = stringField(note.folder);
	const folder = isOpaqueFolderId(reported) ? undefined : reported;
	const branch = stringField(note.branch);
	const projectId = stringField(note.projectId);
	store.setChatMeta(note.chatId, {
		...(projectId ? { projectId } : {}),
		...(note.fields
			? { fields: { ...info.meta?.fields, ...note.fields } }
			: {}),
		...(folder ? { folder } : {}),
		...(branch ? { branch } : {}),
	});
	return true;
}
