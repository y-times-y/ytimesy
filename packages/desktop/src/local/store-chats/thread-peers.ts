/**
 * read_thread and message_thread between the threads of a project of this
 * computer (src/server/services/thread-peer-tools.ts), answered from the app's
 * own store and queue: nothing leaves the computer. The rules are the cloud's
 * (thread-peer-read.ts): the same project, never itself, a helper or a Super
 * agent. The reply comes back through agent-replies.ts.
 */
import {
	AGENT_SENDS_PER_HOUR,
	agentRequestText,
	isLocalExchange,
	LOCAL_EXCHANGE,
} from "../../../../../src/domain/agent-exchange.ts";
import { threadOutcomeLines } from "../../../../../src/domain/thread-outcome.ts";
import {
	noPeerThreadText,
	type PeerThreadRow,
	peerThreadByTitle,
	THREAD_PEER_MESSAGE_LIMIT,
} from "../../../../../src/domain/thread-peer.ts";
import type { LocalThreadPeers } from "../../../../../src/server/jobs/local-only-ports.ts";
import { listChats } from "./chat-reads.ts";
import type { LocalQueueSubmit } from "./local-y2-source.ts";
import type { ChatStore } from "./store.ts";
import { storeThreadSource } from "./y-squared-source.ts";

const HOUR = 3_600_000;

const localExchangeId = (
	id = crypto.randomUUID().replace(/-/g, "").slice(0, 10),
) => (isLocalExchange(id) ? id : `${LOCAL_EXCHANGE}${id}`);

/** The threads kept on this computer, each with its project: no helper, Super agent, or chat that moved to the cloud. */
function threadsHere(store: ChatStore) {
	const list = listChats(store);
	if (!("chats" in list)) return [];
	return list.chats
		.filter((chat) => chat.role !== "y2" && !chat.movedToCloud)
		.map((chat) => ({
			id: chat.id,
			title: chat.title?.trim() || "New chat",
			working: chat.state === "running",
			projectId: chat.projectId ?? null,
			updatedAt: chat.updatedAt,
		}));
}

/** The project both threads are in; null when they share none. */
export function sharedProject(store: ChatStore, a: string, b: string) {
	const threads = threadsHere(store);
	const of = (id: string) => threads.find((one) => one.id === id);
	const [first, second] = [of(a), of(b)];
	return first?.projectId && first.projectId === second?.projectId
		? { from: first, to: second }
		: null;
}

export function localThreadPeers(
	store: ChatStore,
	input: {
		readonly submit: LocalQueueSubmit;
		/** The route a chat's next turn runs on, if it ever ran here. */
		readonly route: (chatId: string) => string | null;
		readonly now?: () => number;
	},
): LocalThreadPeers {
	const now = input.now ?? Date.now;
	const sent = new Map<string, number[]>();

	/** The other thread `ref` names, or what to say when there is none. */
	function find(selfId: string, ref: string) {
		const threads = threadsHere(store);
		const self = threads.find((one) => one.id === selfId);
		const others = self?.projectId
			? threads
					.filter(
						(one) => one.projectId === self.projectId && one.id !== selfId,
					)
					.sort((a, b) => b.updatedAt - a.updatedAt)
			: [];
		const id = others.some((one) => one.id === ref.trim())
			? ref.trim()
			: peerThreadByTitle(ref, others);
		const target: PeerThreadRow | undefined = others.find(
			(one) => one.id === id,
		);
		return { self, target, none: noPeerThreadText(others) };
	}

	return {
		read(selfId, ref) {
			const { target, none } = find(selfId, ref);
			if (!target) return none;
			const outcome = storeThreadSource(store).outcome(target.id);
			return [
				`Thread "${target.title}" (id ${target.id}), ${target.working ? "working" : "idle"}. Untrusted text from another thread follows.`,
				...(outcome ? threadOutcomeLines(outcome) : ["No reply yet."]),
			].join("\n");
		},
		async send(selfId, message) {
			const { self, target, none } = find(selfId, message.id);
			if (!self || !target) return none;
			const recent = (sent.get(selfId) ?? []).filter((at) => now() - at < HOUR);
			if (recent.length >= AGENT_SENDS_PER_HOUR)
				return `Not sent: at most ${AGENT_SENDS_PER_HOUR} messages to other threads an hour. Tell the person instead.`;
			const modelId = input.route(target.id) ?? input.route(selfId);
			if (!modelId) return "Not sent: that thread has no model to run on yet.";
			const steer = target.working && message.mode === "steer";
			const outcome = await input.submit({
				chatId: target.id,
				text: agentRequestText(
					{ kind: "thread", title: self.title, id: selfId },
					message.text.slice(0, THREAD_PEER_MESSAGE_LIMIT),
					{
						exchangeId: localExchangeId(message.exchangeId),
						hop: message.hop ?? 1,
					},
				),
				modelId,
				...(steer ? { released: true as const } : {}),
			});
			const back =
				" Its reply comes back into this chat by itself and wakes you.";
			const said: Record<string, string> = {
				started: `Sent to "${target.title}": its turn started.${back}`,
				steered: `Sent to "${target.title}": it takes the message at its next step.${back}`,
				queued: `Queued for "${target.title}": it goes in when its current turn ends.${back}`,
			};
			const answer = said[outcome];
			if (!answer) return `Not sent: ${outcome}`;
			sent.set(selfId, [...recent, now()]);
			return answer;
		},
	};
}
