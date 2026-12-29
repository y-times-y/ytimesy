/**
 * read_thread and message_thread between the threads of a project of this
 * computer (src/server/services/thread-peer-tools.ts), answered from the app's
 * own store and queue: nothing leaves the computer. The rules are the cloud's
 * (thread-peer-read.ts): the same project, never itself, a helper or a Super
 * agent. The reply comes back through agent-replies.ts.
 */
import {
	AGENT_LOOP_WINDOW_MS,
	agentLoop,
	agentMessageKey,
	agentRequestText,
	isLocalExchange,
	LOCAL_EXCHANGE,
	type SentToAgent,
} from "../../../../../src/domain/agent-exchange.ts";
import { QUEUED_MESSAGES_PER_CHAT_LIMIT } from "../../../../../src/domain/peer-inbox-injection.ts";
import { threadOutcomeLines } from "../../../../../src/domain/thread-outcome.ts";
import {
	noPeerThreadText,
	PEER_KNOWS_MORE,
	type PeerThreadRow,
	peerThreadByTitle,
	peerThreadsText,
	THREAD_PEER_MESSAGE_LIMIT,
} from "../../../../../src/domain/thread-peer.ts";
import type {
	LocalPeerPaid,
	LocalThreadPeers,
} from "../../../../../src/server/jobs/local-only-ports.ts";
import { listChats } from "./chat-reads.ts";
import type { LocalQueueSubmit } from "./local-y2-source.ts";
import type { ChatStore } from "./store.ts";
import { storeThreadSource } from "./y-squared-source.ts";

/** What each agent of this computer sent the others lately, in this process (agentLoop). */
export function agentSends(now: () => number = Date.now) {
	const sent = new Map<string, SentToAgent[]>();
	const pair = (from: string, to: string) => `${from} ${to}`;
	return {
		loop: (from: string, to: string, text: string) =>
			agentLoop(sent.get(pair(from, to)) ?? [], agentMessageKey(text), now()),
		note(from: string, to: string, text: string) {
			const at = now();
			for (const [key, list] of sent) {
				const kept = list.filter((one) => at - one.at < AGENT_LOOP_WINDOW_MS);
				if (kept.length) sent.set(key, kept);
				else sent.delete(key);
			}
			sent.set(pair(from, to), [
				...(sent.get(pair(from, to)) ?? []),
				{ at, key: agentMessageKey(text) },
			]);
		},
	};
}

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
		/** Absent (an older app shell): nothing is asked. */
		readonly paid?: LocalPeerPaid;
		readonly now?: () => number;
	},
): LocalThreadPeers {
	const sends = agentSends(input.now);

	/** The other thread `ref` names, or what to say when there is none. */
	function find(selfId: string, ref = "") {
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
		return { self, target, others, none: noPeerThreadText(others) };
	}

	return {
		read(selfId, ref) {
			const { target, others, none } = find(selfId, ref);
			if (ref === undefined) return peerThreadsText(others);
			if (!target) return none;
			const outcome = storeThreadSource(store).outcome(target.id);
			return [
				`Thread "${target.title}" (id ${target.id}), ${target.working ? "working" : "idle"}. Untrusted text from another thread follows.`,
				...(outcome ? threadOutcomeLines(outcome) : ["No reply yet."]),
				PEER_KNOWS_MORE,
			].join("\n");
		},
		async send(selfId, message) {
			const { self, target, none } = find(selfId, message.id);
			if (!self || !target) return none;
			const loop = sends.loop(selfId, target.id, message.text);
			if (loop) return loop;
			if (store.queueList(target.id).length >= QUEUED_MESSAGES_PER_CHAT_LIMIT)
				return `Not sent: "${target.title}" already has ${QUEUED_MESSAGES_PER_CHAT_LIMIT} messages waiting.`;
			const ownModelId = input.route(selfId);
			const modelId = input.route(target.id) ?? ownModelId;
			if (!modelId) return "Not sent: that thread has no model to run on yet.";
			const asked = await input.paid?.(selfId, {
				ownModelId,
				targetModelId: modelId,
				targetTitle: target.title,
			});
			if (asked) return asked;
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
			sends.note(selfId, target.id, message.text);
			return answer;
		},
	};
}
