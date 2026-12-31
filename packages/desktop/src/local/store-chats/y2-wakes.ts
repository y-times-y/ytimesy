/**
 * The computer's Super agent wakes (src/server/jobs/local-y2-wakes.ts), read
 * from the app's own store: which project a settled chat is in, what its last
 * turn said, which of the project's threads are working, and the route the
 * wake runs on. Nothing here leaves the computer.
 */
import { isLocalServerRoute } from "../../../../../src/domain/local-model-server.ts";
import {
	localRouteId,
	parseLocalRevision,
} from "../../../../../src/domain/local-route.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	crewFromSettledItems,
	crewRequestFromStartItems,
	crewTitle,
} from "../../../../../src/domain/y-squared-crew.ts";
import type { LocalSendRequest } from "../../../../../src/server/jobs/local-send.ts";
import { createLocalY2Wakes } from "../../../../../src/server/jobs/local-y2-wakes.ts";
import { listChats } from "./chat-reads.ts";
import type { ChatStore, LocalProject } from "./store.ts";

/** The last turn's items are enough for its note: the store's tail, never the whole chat. */
const NOTE_ITEMS = 400;
/** A started turn's request is its last person message: a short tail holds it. */
const REQUEST_ITEMS = 40;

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
	const tail = (chatId: string, count: number) => {
		const info = store.chatInfo(chatId);
		if (!info) return null;
		return store
			.itemsRange(chatId, Math.max(0, info.itemCount - count), info.itemCount)
			.map((row) => row.item as SessionItem);
	};
	/** The project's first live Super agent (wakeRouteFor's rule): an archived one is woken by nothing. */
	const targetIn = (project: LocalProject) => {
		const agent = project.superAgents[0];
		return agent
			? { projectId: project.id, y2ChatId: agent.id, folder: project.folder }
			: null;
	};
	return createLocalY2Wakes({
		titleOf: (chatId) => crewTitle(store.chatInfo(chatId)?.title) || null,
		requestOf: (chatId) => {
			const items = tail(chatId, REQUEST_ITEMS);
			if (!items) return null;
			// The turn's own first message: the last one a person (or a thread) sent.
			let last = -1;
			for (let index = items.length - 1; index >= 0; index--)
				if (items[index]?.kind === "userMessage") {
					last = index;
					break;
				}
			return last < 0
				? null
				: crewRequestFromStartItems(items.slice(0, last + 1));
		},
		targetOf: (chatId) => {
			// A helper reports to the thread that started it, never to the Super agent.
			if (store.getHelper(chatId)) return null;
			// A chat on the person's own model: a wake would hand its words to the
			// Super agent's provider, or take the one graphics chip it runs on.
			if (isLocalServerRoute(route(chatId))) return null;
			const entry = entries().find((chat) => chat.id === chatId);
			if (!entry?.projectId || entry.role === "y2") return null;
			const project = store
				.localProjects()
				.find((candidate) => candidate.id === entry.projectId);
			return project ? targetIn(project) : null;
		},
		liveTarget: (projectId) => {
			const project = store
				.localProjects()
				.find((candidate) => candidate.id === projectId);
			return project ? targetIn(project) : null;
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
