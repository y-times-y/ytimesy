/**
 * The local chat store as the source of a live read from the web or a phone
 * (docs/design/local-first-chats.md 3.5): the computer answers `page`, `since`,
 * `subscribe`, `detail`, `blob`, `canvas`, `files` and `titles` from its own
 * store. This implements `LiveReadHandler` (src/server/jobs/device-live-reads.ts)
 * against the phase-1 read APIs; the desktop page's own reads (phase 2, the
 * bridge's `chats.*`) are separate and do not go through here.
 *
 * Reads are decrypted per request, for the one chat asked about, and nothing is
 * cached: the plaintext lives only in the answer in flight.
 */

import {
	BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
	runningBackgroundCommands,
} from "../../../../../src/domain/background-command.ts";
import {
	LOCAL_HELPER_TURNS,
	type LocalHelperReads,
	localChatListedModel,
} from "../../../../../src/domain/local-chat-reads.ts";
import { listedOnComputer } from "../../../../../src/domain/local-thread-list.ts";
import { pageItem } from "../../../../../src/domain/page-item-diet.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { isPrimarySuperAgent } from "../../../../../src/domain/super-agents.ts";
import {
	OPEN_PAGE_FALLBACK_TURNS,
	OPEN_PAGE_MIN_ITEMS,
	OPEN_PAGE_MIN_TURNS,
	OPEN_PAGE_TURNS,
	TRANSCRIPT_PAGE_TURNS,
	transcriptPageBefore,
} from "../../../../../src/domain/transcript-page.ts";
import type {
	ComputerAnswer,
	LiveReadHandler,
} from "../../../../../src/server/jobs/device-live-reads.ts";
import type { QueuedChange } from "../../../../../src/server/jobs/device-runner.ts";
import { listChats, readPage } from "./chat-reads.ts";
import { queuedItems } from "./chat-requests.ts";
import type { ChatStore } from "./store.ts";

/**
 * What the computer does for the web's list, send, stop and place (the
 * local-only user's computer as a whole). Each write is the computer's own:
 * a send is the same send as from the app's window, a start picks the folder
 * from this computer's allowed list (the web names it by an opaque id, never
 * a path), Stop is the window's Stop.
 */
export type ComputerOptions = {
	/** The folders this computer allows chats in (paths; they never leave it). */
	readonly folders: () => readonly string[];
	readonly send?: (
		chatId: string,
		input: Parameters<NonNullable<LiveReadHandler["send"]>>[1],
	) => Promise<ComputerAnswer>;
	/** Starts a chat in an allowed folder (its path) under a project; answers the new chat's id. */
	readonly start?: (input: {
		projectId: string;
		folder: string;
	}) => Promise<ComputerAnswer>;
	/** True when a turn of the chat was running and has been told to stop. */
	readonly stop?: (chatId: string) => boolean;
	/** Send now, Edit and Remove on a message waiting here. */
	readonly changeQueued?: (change: QueuedChange) => boolean;
};

const LIST_DEFAULT = 50;

/** The last name of a folder path (either separator): all the web learns of it. */
export function groupName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
}

export type StoreLiveReadOptions = {
	/** The computer ops of a local-only user's computer; absent: none is served. */
	readonly computer?: ComputerOptions;
	/** The chat's title on this computer, when the app keeps one (phase 2); absent: none is shown. */
	readonly titleOf?: (chatId: string) => string | null;
	/** The chat's worktree files (list when `path` is absent); absent: the op answers not-found. */
	readonly files?: (
		chatId: string,
		path: string | undefined,
	) => Promise<unknown>;
	/** How often a subscription looks for new items. */
	readonly pollMs?: number;
};

const SUBSCRIBE_BATCH_ITEMS = 200;
/** The newest items read first for a page; widened while the page reaches the window's start. */
const FIRST_WINDOW = 120;

type Row = { position: number; rev: number; item: SessionItem };

/**
 * The page that ends before position `end`: its last `turns` turns, from a
 * window of the newest rows (only those are read and opened), widened while
 * the page reaches the window's first row.
 */
function pageBefore(
	store: ChatStore,
	chatId: string,
	end: number,
	turns: number,
): { rows: Row[]; hasOlderItems: boolean } {
	for (let width = FIRST_WINDOW; ; width *= 4) {
		const start = Math.max(0, end - width);
		const rows = store.itemsRange(chatId, start, end);
		const page = transcriptPageBefore(
			rows.map((row) => row.item),
			rows.length,
			turns,
		);
		if (start > 0 && page.items.length >= rows.length) continue;
		return {
			rows: rows.slice(rows.length - page.items.length),
			hasOlderItems: start > 0 ? true : page.hasOlderItems,
		};
	}
}

export function storeLiveReadHandler(
	store: ChatStore,
	options: StoreLiveReadOptions = {},
): LiveReadHandler {
	// One chat's row (never the whole list: a computer holds hundreds).
	const summary = (chatId: string) => store.chatInfo(chatId) ?? undefined;
	const itemsRev = (chatId: string) => summary(chatId)?.itemsRev ?? 0;
	/** What waits in this computer's queue for the chat, for a viewer that may change it here. */
	const waiting = (chatId: string) =>
		options.computer?.changeQueued
			? { queued: queuedItems(store, chatId) }
			: {};
	// The chat is in the cloud now and this copy is a snapshot: the browser is told, and reads the server.
	const moved = (chatId: string) =>
		summary(chatId)?.meta?.movedToCloud ? { moved: true as const } : {};
	const since = (chatId: string, rev: number) => {
		// Only the rows from the first one written after `rev` are read and opened.
		const from = store.firstChangedAfter(chatId, rev);
		const items =
			from === null
				? []
				: store
						.itemsRange(chatId, from, Number.MAX_SAFE_INTEGER)
						.filter((entry) => entry.rev > rev);
		return {
			items: items.slice(0, SUBSCRIBE_BATCH_ITEMS),
			// More after this batch: the viewer asks again from the last rev it got.
			more: items.length > SUBSCRIBE_BATCH_ITEMS,
			itemsRev: itemsRev(chatId),
			state: summary(chatId)?.state ?? "idle",
			...waiting(chatId),
			...moved(chatId),
		};
	};
	/** A project's Super agent before its first message: listed, read as an empty chat of this computer. */
	const unrunY2 = (chatId: string) =>
		summary(chatId) === undefined && store.localY2Project(chatId) !== null;
	const base: LiveReadHandler = {
		has: (chatId) => summary(chatId) !== undefined || unrunY2(chatId),
		async page(chatId, args) {
			if (unrunY2(chatId))
				return { items: [], hasOlderItems: false, itemsRev: 0, state: "idle" };
			const info = store.chatInfo(chatId);
			// Its last send or pick here, else its last turn's model: a thread the
			// Super agent started was never sent to from a composer.
			const model = localChatListedModel({
				fields: info?.meta?.fields,
				route: info?.meta?.route,
			});
			const listedAt = info?.meta?.fields?.listedModelAt;
			const modelAt = typeof listedAt === "number" ? listedAt : undefined;
			const count = info?.itemCount ?? 0;
			let page: { rows: Row[]; hasOlderItems: boolean };
			if (args.beforeId) {
				const at = store.positionOfItem(chatId, args.beforeId);
				// A restore rewrote the history: the viewer reads the chat again.
				if (at === null)
					return { items: [], hasOlderItems: false, restart: true };
				page = pageBefore(
					store,
					chatId,
					at,
					args.turns ?? TRANSCRIPT_PAGE_TURNS,
				);
			} else {
				// The page a chat opens on, by the open page's rules: its last few
				// turns, widened once when they are too short to fill a screen.
				const asked = Math.max(
					args.turns ?? OPEN_PAGE_TURNS,
					OPEN_PAGE_MIN_TURNS,
				);
				page = pageBefore(store, chatId, count, asked);
				if (
					args.turns === undefined &&
					page.hasOlderItems &&
					page.rows.length < OPEN_PAGE_MIN_ITEMS
				)
					page = pageBefore(store, chatId, count, OPEN_PAGE_FALLBACK_TURNS);
			}
			return {
				items: page.rows.map((row) => ({
					position: row.position,
					rev: row.rev,
					// As a page carries an item: a tool's whole output is one `detail` read away.
					item: pageItem(row.item, chatId),
				})),
				hasOlderItems: page.hasOlderItems,
				itemsRev: info?.itemsRev ?? 0,
				state: info?.state ?? "idle",
				...waiting(chatId),
				...moved(chatId),
				// The chat's own model (its last send or pick here): a browser has no
				// other record of it, and showed the last model picked anywhere.
				...(model ? { model, ...(modelAt ? { modelAt } : {}) } : {}),
			};
		},
		async since(chatId, rev) {
			return since(chatId, rev);
		},
		async subscribe(chatId, rev, emit, signal) {
			let held = rev;
			const wait = (ms: number) =>
				new Promise<void>((resolve) => {
					const timer = setTimeout(done, ms);
					signal.addEventListener("abort", done, { once: true });
					function done() {
						clearTimeout(timer);
						signal.removeEventListener("abort", done);
						resolve();
					}
				});
			while (!signal.aborted) {
				const current = itemsRev(chatId);
				if (current > held) {
					const delta = since(chatId, held);
					const last = delta.items.at(-1)?.rev ?? held;
					await emit(delta);
					held = delta.more ? last : Math.max(current, last);
					if (delta.more) continue;
				}
				await wait(options.pollMs ?? 500);
			}
		},
		async detail(chatId, itemId) {
			// By its indexed id first: one row read, not the whole chat.
			const at = store.positionOfItem(chatId, itemId);
			const row =
				at === null ? undefined : store.itemsRange(chatId, at, at + 1)[0];
			if (row && (row.item as { id?: unknown }).id === itemId)
				return { position: row.position, rev: row.rev, item: row.item };
			const entry = store.items(chatId).find((candidate) => {
				const item = candidate.item as { id?: unknown };
				return item.id === itemId;
			});
			return entry
				? { position: entry.position, rev: entry.rev, item: entry.item }
				: null;
		},
		async blob(_chatId, hash, range) {
			// Blobs are content-addressed by a keyed hash nobody can guess; the
			// chat check (`has`) already ran.
			const bytes = store.blob(hash);
			if (!bytes) return null;
			const from = range.from ?? 0;
			const to = range.to ?? bytes.length;
			return new Uint8Array(bytes.subarray(from, Math.min(to, bytes.length)));
		},
		async canvas(chatId, canvasId) {
			if (canvasId) return store.canvas(chatId, canvasId);
			// The newest canvas item of the chat.
			const items = store.items(chatId);
			for (let index = items.length - 1; index >= 0; index--) {
				const item = items[index]?.item as
					| { kind?: string; id?: string }
					| undefined;
				if (item?.kind === "canvas" && item.id) {
					return store.canvas(chatId, item.id) ?? items[index]?.item ?? null;
				}
			}
			return null;
		},
		async files(chatId, path) {
			return options.files ? options.files(chatId, path) : null;
		},
		async titles(chatIds) {
			const out: Record<string, string> = {};
			for (const id of chatIds) {
				const title = summary(id) ? options.titleOf?.(id) : null;
				if (title) out[id] = title;
			}
			return out;
		},
		// The chat's helpers as the app's own agents list reads them
		// (local-helper-read.ts): the web shows the same rows and finish cards.
		async helpers(chatId): Promise<LocalHelperReads> {
			const listed = listChats(store);
			const helpers = listed.available
				? (listed.helpers ?? []).filter((helper) => helper.rootId === chatId)
				: [];
			const pages: Record<string, LocalHelperReads["pages"][string]> = {};
			for (const helper of helpers) {
				const page = readPage(store, {
					chatId: helper.id,
					turns: LOCAL_HELPER_TURNS,
				});
				if (page.local)
					pages[helper.id] = { items: page.items, turnStatus: page.turnStatus };
			}
			return { helpers, pages };
		},
	};
	const computer = options.computer;
	if (!computer) return base;
	const cursorStart = (cursor: string | undefined) => {
		const start = Number(cursor);
		return Number.isInteger(start) && start > 0 ? start : 0;
	};
	return {
		...base,
		async list(args) {
			// The app's own list decides where a chat belongs (its project, a
			// project's Super agent, one that has not run yet), so the web lists
			// each chat where the app on this computer does.
			const own = listChats(store);
			const listed = new Map(
				(own.available ? own.chats : []).map((entry) => [entry.id, entry]),
			);
			const helpers = store.helperIds();
			const infos = new Map(
				store
					.chatInfos()
					.filter((info) => !info.meta?.hiddenAt && !helpers.has(info.id))
					.map((info) => [info.id, info]),
			);
			// The same chats the app on this computer lists (listedOnComputer).
			const visible = [...listed.values()]
				.filter(
					(entry) =>
						(infos.has(entry.id) || entry.role === "y2") &&
						listedOnComputer(entry),
				)
				.sort((a, b) => b.updatedAt - a.updatedAt);
			const query = args.query?.toLowerCase();
			const matching = (
				query
					? visible.filter((entry) =>
							(entry.title ?? "").toLowerCase().includes(query),
						)
					: visible
			).filter((entry) => entry.role !== "y2");
			const start = cursorStart(args.cursor);
			const end = start + (args.limit ?? LIST_DEFAULT);
			// Each project's Super agent is on the first page, whatever its age: it
			// is the project's own row, not one of its chats (past the first page,
			// the web showed it as "Loading..." for good).
			const superAgents =
				start === 0 && !query
					? visible.filter((entry) => entry.role === "y2")
					: [];
			const groups = new Map<string, number>();
			for (const entry of visible) {
				const name = entry.folder ? groupName(entry.folder) : null;
				if (name) groups.set(name, (groups.get(name) ?? 0) + 1);
			}
			return {
				// Display names only: a folder's path never leaves this computer.
				rows: [...superAgents, ...matching.slice(start, end)].map((entry) => {
					const info = infos.get(entry.id);
					return {
						id: entry.id,
						title: entry.title,
						state: entry.state,
						...(entry.waitingOn ? { waitingOn: entry.waitingOn } : {}),
						...(entry.workedSince ? { workedSince: entry.workedSince } : {}),
						updatedAt: entry.updatedAt,
						...(entry.folder ? { group: groupName(entry.folder) } : {}),
						...(entry.projectId ? { projectId: entry.projectId } : {}),
						...(entry.role ? { role: entry.role } : {}),
						...(localChatListedModel(info?.meta)
							? { model: localChatListedModel(info?.meta) as string }
							: {}),
						...(info?.meta?.importedFrom
							? { importedFrom: info.meta.importedFrom }
							: {}),
						...(info?.incomplete ? { incomplete: true } : {}),
					};
				}),
				groups: [...groups].map(([name, count]) => ({ name, count })),
				// The projects of this computer, each with its Super agent, and its
				// folder by the opaque id a new chat there names (never the path).
				projects: store.localProjects().map((project) => ({
					id: project.id,
					name: project.name,
					y2: project.y2,
					y2ChatId: project.y2ChatId,
					...(project.archivedSuperAgents.some(isPrimarySuperAgent)
						? { y2Archived: true as const }
						: {}),
					folderId: store.folderId(project.folder),
				})),
				// The folders a new chat may start in: an opaque id each, which `place` takes back.
				folders: computer.folders().map((folder) => ({
					id: store.folderId(folder),
					name: groupName(folder),
				})),
				...(end < matching.length ? { next: String(end) } : {}),
			};
		},
		...(computer.send ? { send: computer.send } : {}),
		...(computer.start
			? {
					async place(input) {
						const folder = computer
							.folders()
							.find((path) => store.folderId(path) === input.newChat.folderId);
						if (!folder) return { ok: false, code: "not-found" } as const;
						return computer.start?.({
							projectId: input.newChat.projectId,
							folder,
						}) as Promise<ComputerAnswer>;
					},
				}
			: {}),
		...(computer.stop
			? {
					async stop(chatId, commandId) {
						// One command left running in the chat (only of this chat), or its turn.
						const target =
							commandId &&
							runningBackgroundCommands(
								store.items(chatId).map((entry) => entry.item),
								Date.now(),
								BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
							).some((command) => command.id === commandId)
								? commandId
								: commandId
									? null
									: chatId;
						return {
							ok: true,
							data: {
								stopped: target !== null && computer.stop?.(target) === true,
							},
						} as const;
					},
				}
			: {}),
		...(computer.changeQueued
			? {
					async queued(chatId, change) {
						return {
							ok: true,
							data: {
								done: computer.changeQueued?.({ chatId, ...change }) === true,
								queued: queuedItems(store, chatId),
							},
						} as const;
					},
				}
			: {}),
	};
}
