/**
 * What the computer Y² of a project of this computer reads: the project's
 * threads in the app's own store (docs/design/local-only-chats.md, phase 4).
 * Built per turn from the store; nothing here leaves the computer.
 */
import type {
	LocalThread,
	LocalYSquaredSource,
} from "../../../../../src/server/jobs/local-y-squared.ts";
import { listChats } from "./chat-reads.ts";
import type { ChatStore } from "./store.ts";
import { storeThreadSource } from "./y-squared-source.ts";

/** Threads read with their words (the most recently active); the rest are listed by title and state. */
const WORDS_FOR = 40;
/** The most threads one answer lists. */
const THREAD_LIMIT = 120;

function wordsOf(store: ChatStore, chatId: string) {
	try {
		const thread = storeThreadSource(store).thread(chatId);
		return {
			lastRequest: thread?.lastRequest ?? null,
			lastReply: thread?.lastReply ?? null,
		};
	} catch {
		// A chat the store cannot read: listed by title and state only.
		return { lastRequest: null, lastReply: null };
	}
}

/**
 * The source for the Y² of one project: null when the project is not here or
 * has no Y². `threads()` is the project's root chats (never the Y² itself,
 * never an archived one), newest first.
 */
export function localY2Source(
	store: ChatStore,
	projectId: string,
	/** Which of the project's Super agents reads (default: the primary). */
	agentId?: string,
): LocalYSquaredSource | null {
	const project = store.localProjects().find((entry) => entry.id === projectId);
	if (!project?.y2) return null;
	const self =
		project.superAgents.find((agent) => agent.id === agentId) ??
		project.superAgents[0];
	if (!self) return null;
	const agentIds = new Set(project.superAgents.map((agent) => agent.id));
	const listed = (): LocalThread[] => {
		const list = listChats(store);
		if (!("chats" in list)) return [];
		const rows = list.chats
			.filter(
				(entry) =>
					entry.projectId === project.id &&
					entry.role !== "y2" &&
					!agentIds.has(entry.id),
			)
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.slice(0, THREAD_LIMIT);
		return rows.map((entry, index) => {
			const words =
				index < WORDS_FOR
					? wordsOf(store, entry.id)
					: { lastRequest: null, lastReply: null };
			return {
				id: entry.id,
				title: entry.title?.trim() || "New chat",
				state: entry.state,
				createdAt: entry.updatedAt,
				updatedAt: entry.updatedAt,
				folder: entry.folder ?? null,
				branch: entry.branch ?? null,
				modelId: store.chatInfo(entry.id)?.meta?.route?.modelId ?? null,
				itemCount: entry.itemsRev,
				...words,
			};
		});
	};
	return {
		projectId: project.id,
		projectName: project.name,
		y2ChatId: self.id,
		superAgents: () =>
			store.localProjects().find((entry) => entry.id === project.id)
				?.superAgents ?? [],
		threads: listed,
		thread: (chatId) => {
			const found = listed().find((thread) => thread.id === chatId);
			if (found) return found;
			// A helper of one of the project's threads: not listed (it is not a thread
			// of its own), but read by id, as the cloud's tools tell it apart.
			const helper = store.getHelper(chatId);
			if (!helper) return null;
			const lead = listed().find((thread) => thread.id === helper.rootId);
			if (!lead) return null;
			const info = store.chatInfo(helper.id);
			return {
				id: helper.id,
				title: helper.title,
				state:
					helper.turnStatus === "running"
						? "running"
						: helper.taskState === "failed"
							? "failed"
							: "idle",
				createdAt: Date.parse(helper.createdAt) || 0,
				updatedAt: info?.updatedAt ?? (Date.parse(helper.updatedAt) || 0),
				folder: lead.folder ?? null,
				branch: info?.meta?.branch ?? null,
				modelId: helper.listedModelId,
				itemCount: info?.itemsRev ?? 0,
				parentId: helper.parentId,
				role: helper.role,
				...wordsOf(store, helper.id),
			};
		},
	};
}
