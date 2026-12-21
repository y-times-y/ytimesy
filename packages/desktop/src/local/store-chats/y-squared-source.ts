/**
 * What a computer's Y² reads of its threads (local-first phase 3,
 * docs/design/local-first-chats.md 3.7): from this computer's store, in full.
 * The server holds only a neutral label and a state for such a chat, so the
 * title, the last request and reply, the final turn's outcome and the canvases
 * are read here. Whole copies only: a chat this store holds partly is the
 * server's to answer (null).
 */

import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import type {
	ThreadCanvas,
	ThreadOutcomeItem,
} from "../../../../../src/domain/thread-outcome.ts";
import type {
	LocalThread,
	LocalThreadSource,
} from "../../../../../src/server/services/y-squared-local-deps.ts";
import type { ChatStore } from "./store.ts";

/** The crew keeps a request this short; a reply is cut to what a row can hold. */
const REQUEST_LIMIT = 200;
const REPLY_LIMIT = 600;
/** How many of the newest items are read for a row (a chat can be thousands long). */
const TAIL = 400;

const cut = (text: string, limit: number) =>
	text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

function tail(store: ChatStore, chatId: string, itemCount: number) {
	return store
		.itemsRange(chatId, Math.max(0, itemCount - TAIL), itemCount)
		.map((row) => row.item as SessionItem & Record<string, unknown>);
}

export function storeThreadSource(store: ChatStore): LocalThreadSource {
	const whole = (id: string) => {
		const info = store.chatInfo(id);
		return info?.fromStart && !info.incomplete ? info : null;
	};
	return {
		thread(id): LocalThread | null {
			const info = whole(id);
			if (!info) return null;
			const items = tail(store, id, info.itemCount);
			const last = (kind: string) =>
				[...items].reverse().find((item) => item.kind === kind) as
					| { text?: string }
					| undefined;
			const request = last("userMessage")?.text?.trim();
			const reply = last("agentMessage")?.text?.trim();
			return {
				id,
				title: info.title ?? "Untitled",
				createdAt: info.updatedAt,
				updatedAt: info.updatedAt,
				lastRequest: request ? cut(request, REQUEST_LIMIT) : null,
				lastReply: reply ? cut(reply, REPLY_LIMIT) : null,
			};
		},
		outcome(id) {
			const info = whole(id);
			if (!info) return null;
			const items = tail(store, id, info.itemCount);
			const start = items.reduce(
				(at, item, index) => (item.kind === "userMessage" ? index : at),
				0,
			);
			const final = items
				.slice(start)
				.filter((item) =>
					["agentMessage", "planProposal", "userQuestion", "error"].includes(
						item.kind,
					),
				) as unknown as ThreadOutcomeItem[];
			if (!final.some((item) => item.kind === "agentMessage")) {
				const earlier = [...items]
					.slice(0, start)
					.reverse()
					.find((item) => item.kind === "agentMessage");
				if (earlier) final.unshift(earlier as unknown as ThreadOutcomeItem);
			}
			const newest = new Map<string, ThreadCanvas>();
			for (const item of items) {
				// An inline page is part of the reply, not a canvas of the thread.
				if (item.kind !== "canvas" || (item as { inline?: unknown }).inline)
					continue;
				const canvas = item as unknown as {
					title?: string;
					revision?: number;
					html?: string;
				};
				if (!canvas.title) continue;
				const key = canvas.title.toLowerCase();
				const held = newest.get(key);
				if (!held || (canvas.revision ?? 0) >= held.revision)
					newest.set(key, {
						title: canvas.title,
						revision: canvas.revision ?? 1,
						...(typeof canvas.html === "string"
							? {
									sizeKb: Math.ceil(canvas.html.length / 1024),
									hasImages: /<img\b|data:image\//i.test(canvas.html),
								}
							: {}),
					});
			}
			return { items: final, canvases: [...newest.values()] };
		},
		canvas(id, title) {
			const info = whole(id);
			if (!info) return null;
			let best:
				| { itemId: string; revision: number; html: string; path?: string }
				| undefined;
			let latest = 0;
			for (const item of tail(store, id, info.itemCount)) {
				// An inline page is part of the reply, not a canvas of the thread.
				if (item.kind !== "canvas" || (item as { inline?: unknown }).inline)
					continue;
				const canvas = item as unknown as {
					id: string;
					title?: string;
					revision?: number;
					html?: string;
					path?: string;
				};
				if (canvas.title?.toLowerCase() !== title.toLowerCase()) continue;
				const revision = canvas.revision ?? 1;
				latest = Math.max(latest, revision);
				if (
					typeof canvas.html === "string" &&
					(!best || revision >= best.revision)
				)
					best = {
						itemId: canvas.id,
						revision,
						html: canvas.html,
						...(canvas.path ? { path: canvas.path } : {}),
					};
			}
			return best
				? {
						itemId: best.itemId,
						title,
						revision: best.revision,
						html: best.html,
						...(best.path ? { path: best.path } : {}),
						latestRevision: latest,
					}
				: null;
		},
	};
}
