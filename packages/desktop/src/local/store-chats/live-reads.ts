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

import { pageItem } from "../../../../../src/domain/page-item-diet.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	latestTranscriptPage,
	olderTranscriptPage,
	TRANSCRIPT_PAGE_TURNS,
} from "../../../../../src/domain/transcript-page.ts";
import type {
	ComputerAnswer,
	LiveReadHandler,
} from "../../../../../src/server/jobs/device-live-reads.ts";
import { listChats } from "./chat-reads.ts";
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

export function storeLiveReadHandler(
	store: ChatStore,
	options: StoreLiveReadOptions = {},
): LiveReadHandler {
	const summary = (chatId: string) =>
		store.chats().find((chat) => chat.id === chatId);
	const itemsRev = (chatId: string) => summary(chatId)?.itemsRev ?? 0;
	const since = (chatId: string, rev: number) => {
		const items = store.items(chatId).filter((entry) => entry.rev > rev);
		return {
			items: items.slice(0, SUBSCRIBE_BATCH_ITEMS),
			// More after this batch: the viewer asks again from the last rev it got.
			more: items.length > SUBSCRIBE_BATCH_ITEMS,
			itemsRev: itemsRev(chatId),
			state: summary(chatId)?.state ?? "idle",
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
			const entries = store.items(chatId);
			const items = entries.map((entry) => entry.item);
			const turns = args.turns ?? TRANSCRIPT_PAGE_TURNS;
			const page = args.beforeId
				? olderTranscriptPage(items, args.beforeId, turns)
				: latestTranscriptPage(items, turns);
			// A restore rewrote the history: the viewer reads the chat again.
			if (!page) return { items: [], hasOlderItems: false, restart: true };
			const wanted = new Set<SessionItem>(page.items);
			return {
				items: entries
					.filter((entry) => wanted.has(entry.item))
					.map((entry) => ({
						position: entry.position,
						rev: entry.rev,
						// As a page carries an item: a tool's whole output is one `detail` read away.
						item: pageItem(entry.item, chatId),
					})),
				hasOlderItems: page.hasOlderItems,
				itemsRev: itemsRev(chatId),
				state: summary(chatId)?.state ?? "idle",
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
			const visible = [...listed.values()]
				.filter((entry) => infos.has(entry.id) || entry.role === "y2")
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
						updatedAt: entry.updatedAt,
						...(entry.folder ? { group: groupName(entry.folder) } : {}),
						...(entry.projectId ? { projectId: entry.projectId } : {}),
						...(entry.role ? { role: entry.role } : {}),
						...(info?.meta?.model ? { model: info.meta.model } : {}),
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
					async stop(chatId) {
						return {
							ok: true,
							data: { stopped: computer.stop?.(chatId) === true },
						} as const;
					},
				}
			: {}),
	};
}
