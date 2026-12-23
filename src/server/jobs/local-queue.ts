import type { OutgoingStore, QueuedSend } from "../../domain/local-outgoing";
import {
	contentDecline,
	type LocalSendDeclined,
	type LocalSendRequest,
	type LocalSendResult,
} from "./local-send";

/**
 * The computer's own queue for a chat (local-first phase 2): a message sent
 * while a turn runs in the chat, or behind messages already waiting, is kept
 * here (sealed, in the local store) and started in order, one turn at a time,
 * when the chat is idle. Sends with attachments take the same road: their bytes
 * are sealed blobs of the store and become files on this computer when the
 * message starts.
 *
 * A message that can no longer start (the model route changed, the last turn
 * did not complete, ...) is dropped with a content-free reason, and the next
 * one goes on; the caller tells the person.
 */

export type LocalQueueOutcome =
	| LocalSendResult
	| {
			readonly started: false;
			readonly queued: true;
			readonly position: number;
	  };

export type LocalQueueDeps = {
	readonly store: OutgoingStore;
	/** Starts a send now (startLocalSend): declines `turn-running` while a turn runs. */
	readonly start: (request: LocalSendRequest) => Promise<LocalSendResult>;
	/** Whether the chat has no running turn (the store's state; a turn of the server's claim counts). */
	readonly idle: (chatId: string) => boolean;
	/** A queued message that cannot start any more. */
	readonly dropped: (entry: QueuedSend, reason: LocalSendDeclined) => void;
	/**
	 * Whether this send runs on this computer alone (local-send.ts,
	 * runsLocalOnly): such a chat has no server queue, so a Claude Code message
	 * behind its running turn waits here like any other. Absent: never.
	 */
	readonly runsAlone?: (request: LocalSendRequest) => boolean;
	readonly now?: () => number;
};

export function createLocalQueue(deps: LocalQueueDeps) {
	const { store } = deps;
	const now = deps.now ?? Date.now;
	/** Chats whose started turn has not ended yet: nothing else starts there. */
	const busy = new Set<string>();
	/**
	 * Chats a turn started here alone (no server record): what waits behind it
	 * is theirs too, even before the store notes the chat as local-only (it
	 * does at the turn's first receipt).
	 */
	const alone = new Set<string>();
	const runsAlone = (request: LocalSendRequest) =>
		alone.has(request.chatId) || deps.runsAlone?.(request) === true;
	let pumping: Promise<void> | null = null;
	let again = false;

	function requestOf(entry: QueuedSend): LocalSendRequest {
		const files = (entry.attachments ?? []).flatMap((file) => {
			const bytes = store.blob(file.hash);
			return bytes
				? [
						{
							name: file.name,
							mediaType: file.mediaType,
							base64: Buffer.from(bytes).toString("base64"),
						},
					]
				: [];
		});
		return {
			chatId: entry.chatId,
			text: entry.text,
			sentBy: entry.sentBy,
			modelId: entry.modelId,
			clientTurnId: entry.clientTurnId,
			messageId: entry.messageId,
			...(entry.variant ? { variant: entry.variant } : {}),
			...(entry.speed ? { speed: entry.speed } : {}),
			...(entry.suggest ? { suggest: entry.suggest } : {}),
			...(files.length ? { attachments: files } : {}),
		};
	}

	function enqueue(request: LocalSendRequest) {
		const attachments = (request.attachments ?? []).map((file) => {
			const bytes = Buffer.from(file.base64, "base64");
			return {
				id: crypto.randomUUID(),
				name: file.name,
				mediaType: file.mediaType,
				size: bytes.byteLength,
				hash: store.putBlob(bytes, file.mediaType),
			};
		});
		store.queuePut({
			chatId: request.chatId,
			messageId: request.messageId ?? crypto.randomUUID(),
			clientTurnId: request.clientTurnId,
			text: request.text,
			...(request.sentBy ? { sentBy: request.sentBy } : {}),
			modelId: request.modelId,
			...(request.variant ? { variant: request.variant } : {}),
			...(request.speed ? { speed: request.speed } : {}),
			...(request.suggest ? { suggest: request.suggest } : {}),
			...(attachments.length ? { attachments } : {}),
			queuedAt: now(),
		});
		return {
			started: false as const,
			queued: true as const,
			position: store.queueList(request.chatId).length,
		};
	}

	async function pumpChat(chatId: string) {
		for (;;) {
			if (busy.has(chatId) || !deps.idle(chatId)) return;
			const head = store.queueList(chatId)[0];
			if (!head) return;
			busy.add(chatId);
			let result: LocalSendResult;
			try {
				result = await deps.start(requestOf(head));
			} catch {
				result = { started: false, reason: "off" };
			}
			if (result.started) {
				// The chat stays busy until `turnEnded`.
				store.queueRemove(head.messageId);
				return;
			}
			busy.delete(chatId);
			if (result.reason === "turn-running") return;
			store.queueRemove(head.messageId);
			deps.dropped(head, result.reason);
		}
	}

	async function pump() {
		if (pumping) {
			again = true;
			return pumping;
		}
		pumping = (async () => {
			do {
				again = false;
				for (const chatId of store.queueChats()) await pumpChat(chatId);
			} while (again);
		})().finally(() => {
			pumping = null;
		});
		return pumping;
	}

	return {
		/**
		 * A send from the page: started now when the chat is idle with nothing
		 * waiting; kept in order behind a running turn or waiting messages; or
		 * handed back with the reason it is the server's (`started: false`).
		 */
		async submit(request: LocalSendRequest): Promise<LocalQueueOutcome> {
			const waiting = store.queueList(request.chatId).length > 0;
			if (waiting || busy.has(request.chatId)) {
				// Behind others: the content rules still apply, the state ones are the queue's.
				const reason = contentDecline(request, {
					claudeCode: runsAlone(request),
				});
				if (reason) return { started: false, reason };
				return enqueue(request);
			}
			const startsAlone = runsAlone(request);
			const result = await deps.start(request);
			if (result.started) {
				busy.add(request.chatId);
				if (startsAlone) alone.add(request.chatId);
				return result;
			}
			if (result.reason === "turn-running") return enqueue(request);
			return result;
		},
		/**
		 * A started turn in the chat has ended: the next message starts. A turn
		 * the person stopped starts nothing: what waited behind it is dropped
		 * (told to the person), never started later without them seeing it.
		 */
		async turnEnded(
			chatId: string,
			outcome?: {
				readonly stopped?: boolean;
				/** When the stop was learned: a message queued after it is the next message, not one the stop was about. */
				readonly stoppedAt?: number | null;
			},
		) {
			busy.delete(chatId);
			if (outcome?.stopped)
				for (const entry of store.queueList(chatId)) {
					if (outcome.stoppedAt != null && entry.queuedAt > outcome.stoppedAt)
						continue;
					store.queueRemove(entry.messageId);
					deps.dropped(entry, "stopped");
				}
			await pump();
		},
		/** Starts what waits where the chat is idle (also the safety net behind `turnEnded`, and a restart's resume). */
		pump,
		/** The chat's waiting messages, for the page to show. */
		waiting: (chatId: string) => store.queueList(chatId),
	};
}
