/**
 * What the computer Y² of a project of this computer reads: the project's
 * threads in the app's own store (docs/design/local-only-chats.md, phase 4).
 * Built per turn from the store; nothing here leaves the computer.
 */
import type { DeviceCapabilities } from "../../../../../src/domain/local-capabilities.ts";
import { staleRouteClaims } from "../../../../../src/domain/route-state-check.ts";
import {
	type ComputerLogins,
	computerThreadChoices,
} from "../../../../../src/domain/y-squared-local.ts";
import type {
	LocalThread,
	LocalYSquaredSent,
	LocalYSquaredSource,
} from "../../../../../src/server/jobs/local-y-squared.ts";
import { localRouteOf } from "./agent-replies.ts";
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

/** A message into a chat through the app's own queue (device-runner.ts): what happened, in a word or a reason. */
export type LocalQueueSubmit = (request: {
	chatId: string;
	text: string;
	modelId: string;
	newChat?: { projectId: string; folder: string };
}) => Promise<"started" | "queued" | string>;

/** What the computer can run now, as the runner knows it (its last report to the server). */
export type ComputerOffer = () => {
	readonly capabilities: DeviceCapabilities | null;
	readonly logins: ComputerLogins;
};

/**
 * The source for the Y² of one project: null when the project is not here or
 * has no Y². `threads()` is the project's root chats (never the Y² itself,
 * never an archived one), newest first. With `computer` it lists the
 * computer's models; with `submit` it starts, messages and retries threads.
 */
export function localY2Source(
	store: ChatStore,
	projectId: string,
	/** Which of the project's Super agents reads (default: the primary). */
	agentId?: string,
	run: {
		readonly computer?: ComputerOffer;
		readonly submit?: LocalQueueSubmit;
		/** The Y²'s own route now (its running turn's), else the one its chat keeps. */
		readonly ownModel?: (chatId: string) => string | null;
		/** Routes that finished a turn well here, and when. */
		readonly ran?: () => ReadonlyMap<string, number>;
		/** The list disagrees with a route that just ran here (route-state-check.ts). */
		readonly onMismatch?: (routes: readonly string[]) => void;
	} = {},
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
				// The route id (`local/<provider>/<model>`), as a cloud thread's listed model.
				modelId: localRouteOf(store.chatInfo(entry.id)?.meta?.route),
				itemCount: entry.itemsRev,
				...words,
			};
		});
	};
	const computer = run.computer;
	const submit = run.submit;
	const models = computer
		? () => {
				const offer = computer();
				const choices = computerThreadChoices(
					offer.capabilities,
					true,
					offer.logins,
				);
				const stale = run.ran
					? staleRouteClaims({ ran: run.ran(), choices })
					: [];
				if (stale.length) run.onMismatch?.(stale);
				return choices;
			}
		: undefined;
	const send = submit
		? async (request: {
				chatId: string | null;
				text: string;
				modelId: string;
			}): Promise<LocalYSquaredSent> => {
				const chatId = request.chatId ?? crypto.randomUUID();
				const outcome = await submit({
					chatId,
					text: request.text,
					modelId: request.modelId,
					// A new thread opens in the project's folder, in the project.
					...(request.chatId
						? {}
						: { newChat: { projectId: project.id, folder: project.folder } }),
				});
				if (outcome === "started")
					return { turnStatus: "running", sessionId: chatId };
				if (outcome === "queued")
					return { turnStatus: "queued", sessionId: chatId };
				return { turnStatus: "failed", sessionId: null, failed: outcome };
			}
		: undefined;
	return {
		projectId: project.id,
		projectName: project.name,
		y2ChatId: self.id,
		...(models ? { models } : {}),
		...(send ? { send } : {}),
		ownModelId: () =>
			run.ownModel?.(self.id) ??
			localRouteOf(store.chatInfo(self.id)?.meta?.route),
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
