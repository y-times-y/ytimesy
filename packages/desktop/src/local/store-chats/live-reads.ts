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
import type { LiveReadHandler } from "../../../../../src/server/jobs/device-live-reads.ts";
import type { ChatStore } from "./store.ts";

export type StoreLiveReadOptions = {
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
	return {
		has: (chatId) => summary(chatId) !== undefined,
		async page(chatId, args) {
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
}
