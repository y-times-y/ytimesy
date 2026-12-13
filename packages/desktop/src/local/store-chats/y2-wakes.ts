/**
 * The computer's Super agent wakes (src/server/jobs/local-y2-wakes.ts), read
 * from the app's own store: which project a settled chat is in, what its last
 * turn said, which of the project's threads are working, and the route the
 * wake runs on. Nothing here leaves the computer.
 */
import {
	localRouteId,
	parseLocalRevision,
} from "../../../../../src/domain/local-route.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	crewFromSettledItems,
	crewTitle,
} from "../../../../../src/domain/y-squared-crew.ts";
import type { LocalSendRequest } from "../../../../../src/server/jobs/local-send.ts";
import { createLocalY2Wakes } from "../../../../../src/server/jobs/local-y2-wakes.ts";
import { listChats } from "./chat-reads.ts";
import type { ChatStore } from "./store.ts";

/** The last turn's items are enough for its note: the store's tail, never the whole chat. */
const NOTE_ITEMS = 400;

export function storeY2Wakes(input: {
	readonly store: ChatStore;
	readonly submit: (request: LocalSendRequest) => Promise<unknown>;
}) {
	const { store } = input;
	const entries = () => {
		const list = listChats(store);
		return "chats" in list ? list.chats : [];
	};
	const route = (chatId: string) => {
		const saved = store.chatInfo(chatId)?.meta?.route;
		const provider = parseLocalRevision(saved?.revision)?.provider;
		return saved && provider ? localRouteId(provider, saved.modelId) : null;
	};
	return createLocalY2Wakes({
		targetOf: (chatId) => {
			// A helper reports to the thread that started it, never to the Super agent.
			if (store.getHelper(chatId)) return null;
			const entry = entries().find((chat) => chat.id === chatId);
			if (!entry?.projectId || entry.role === "y2") return null;
			const project = store
				.localProjects()
				.find((candidate) => candidate.id === entry.projectId);
			return project?.y2
				? {
						projectId: project.id,
						y2ChatId: project.y2ChatId,
						folder: project.folder,
					}
				: null;
		},
		noteOf: (chatId, settled) => {
			const info = store.chatInfo(chatId);
			if (!info) return null;
			const items = store
				.itemsRange(
					chatId,
					Math.max(0, info.itemCount - NOTE_ITEMS),
					info.itemCount,
				)
				.map((row) => row.item as SessionItem);
			const note = crewFromSettledItems(items, settled);
			return {
				...note,
				// The title the sidebar shows (the first message's), not the tail's.
				title: crewTitle(info.title) || note.title,
			};
		},
		working: (projectId) =>
			entries()
				.filter(
					(chat) =>
						chat.projectId === projectId &&
						chat.role !== "y2" &&
						chat.state === "running",
				)
				.map((chat) => ({
					id: chat.id,
					title: chat.title ?? "Untitled",
					since: chat.updatedAt,
				})),
		routeFor: (y2ChatId, threadId) => route(y2ChatId) ?? route(threadId),
		exists: (chatId) => store.chatInfo(chatId) !== null,
		submit: input.submit,
		newId: () => crypto.randomUUID(),
		log: (line) => console.log(JSON.stringify({ ytimesy: "y2-wake", ...line })),
	});
}
