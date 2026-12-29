import type { OutgoingStore, QueuedSend } from "../../domain/local-outgoing";
import {
	type MessageAttachment,
	withAttachmentNote,
} from "../../domain/message-attachment";
import {
	queuedUserItem,
	type UserMessageItem,
} from "../../domain/session-item";
import {
	contentDecline,
	type LocalSendDeclined,
	type LocalSendRequest,
	type LocalSendResult,
	materializeAttachments,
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
 *
 * Send now marks a waiting message released: the chat's running turn takes it
 * at its next step (Claude Code reads it from its open input, our own loop from
 * its inbox) and only then does it leave the queue, so a message no turn took
 * still starts by itself when the turn ends. A Super agent's steer is stored
 * released from the start.
 */

/** A released message as a running turn takes it. */
export type SteeredMessage = {
	/** The person's message, as it shows in the chat. */
	readonly item: UserMessageItem;
	/** What the model reads: the text, with the note that names its files. */
	readonly text: string;
};

/** The released messages behind one chat's running turn, as that turn reads them. */
export type QueuedSendsLink = {
	/** How many messages wait here (a move to the cloud would leave them behind). */
	readonly waiting?: () => number;
	readonly released: () => readonly SteeredMessage[];
	readonly taken: (messageId: string) => void;
	readonly onRelease: (listener: () => void) => () => void;
};

export type LocalQueueOutcome =
	| LocalSendResult
	| {
			readonly started: false;
			readonly queued: true;
			readonly position: number;
			/** Stored released (a steer): the running turn was told and takes it at its next step. */
			readonly released?: true;
	  };

/** How a send waits when it has to. Not part of the request: a page's send stays editable. */
export type LocalSubmitOptions = { readonly released?: boolean };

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
	/** Writes a released message's files on this computer (default: where a send's go). */
	readonly materialize?: typeof materializeAttachments;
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
	/** Sends being taken now, by message id: the same one again gets the same answer. */
	const taking = new Map<string, Promise<LocalQueueOutcome>>();
	/** The messages each chat's running turn started from or read (the store holds them a moment later). */
	const inTurn = new Map<string, Set<string>>();
	const nowInTurn = (chatId: string, messageId: string) =>
		inTurn.set(chatId, (inTurn.get(chatId) ?? new Set()).add(messageId));
	/** The running turn of a chat that takes released messages as they come. */
	const takers = new Map<string, () => void>();
	let pumping: Promise<void> | null = null;
	let again = false;

	const filesOf = (entry: QueuedSend) =>
		(entry.attachments ?? []).flatMap((file) => {
			const bytes = store.blob(file.hash);
			return bytes
				? [
						{
							id: file.id,
							name: file.name,
							mediaType: file.mediaType,
							base64: Buffer.from(bytes).toString("base64"),
						},
					]
				: [];
		});

	const waitingOf = (chatId: string, messageId: string) =>
		store.queueList(chatId).find((entry) => entry.messageId === messageId);

	function steered(entry: QueuedSend): SteeredMessage | null {
		let attachments: MessageAttachment[] | undefined;
		try {
			const files = filesOf(entry);
			// The same id each time: a message read twice writes its files once.
			if (files.length)
				attachments = (deps.materialize ?? materializeAttachments)(files);
		} catch {
			// Unwritable here: it waits for its own turn, which says why.
			return null;
		}
		const item = queuedUserItem(
			entry.text,
			entry.messageId,
			undefined,
			attachments,
			entry.sentBy,
		);
		return item
			? { item, text: withAttachmentNote(item.text, attachments) }
			: null;
	}

	function requestOf(entry: QueuedSend): LocalSendRequest {
		const files = filesOf(entry).map(({ id: _id, ...file }) => file);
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

	function enqueue(request: LocalSendRequest, options: LocalSubmitOptions) {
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
			...(options.released ? { released: true as const } : {}),
			queuedAt: now(),
		});
		if (options.released) tellTurn(request.chatId);
		return {
			started: false as const,
			queued: true as const,
			position: store.queueList(request.chatId).length,
			...(options.released ? { released: true as const } : {}),
		};
	}

	/** A message was released: the running turn is told; with none, it starts one. */
	function tellTurn(chatId: string) {
		takers.get(chatId)?.();
		void pump().catch(() => undefined);
	}

	async function pumpChat(chatId: string) {
		for (;;) {
			if (busy.has(chatId) || !deps.idle(chatId)) return;
			const waiting = store.queueList(chatId);
			// A message the person pressed Send on goes first.
			const head = waiting.find((entry) => entry.released) ?? waiting[0];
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
				nowInTurn(chatId, head.messageId);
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

	/** What a message this computer already has is answered with; null for a new one. */
	function takenBefore(
		chatId: string,
		messageId: string,
		turnId: string,
	): LocalQueueOutcome | null {
		const waiting = store.queueList(chatId);
		const at = waiting.findIndex((entry) => entry.messageId === messageId);
		if (at >= 0)
			return {
				started: false,
				queued: true,
				position: at + 1,
				...(waiting[at]?.released ? { released: true as const } : {}),
			};
		if (
			inTurn.get(chatId)?.has(messageId) ||
			(store.positionOfItem?.(chatId, messageId) ?? null) !== null
		)
			return { started: true, turnId, messageId };
		return null;
	}

	async function takeOnce(
		request: LocalSendRequest,
		options: LocalSubmitOptions,
	): Promise<LocalQueueOutcome> {
		const waiting = store.queueList(request.chatId).length > 0;
		if (waiting || busy.has(request.chatId)) {
			// Behind others: the content rules still apply, the state ones are the queue's.
			const reason = contentDecline(request, {
				claudeCode: runsAlone(request),
			});
			if (reason) return { started: false, reason };
			return enqueue(request, options);
		}
		const startsAlone = runsAlone(request);
		const result = await deps.start(request);
		if (result.started) {
			busy.add(request.chatId);
			if (request.messageId) nowInTurn(request.chatId, request.messageId);
			if (startsAlone) alone.add(request.chatId);
			return result;
		}
		if (result.reason === "turn-running") return enqueue(request, options);
		return result;
	}

	return {
		/**
		 * A send from the page: started now when the chat is idle with nothing
		 * waiting; kept in order behind a running turn or waiting messages; or
		 * handed back with the reason it is the server's (`started: false`). The
		 * same message (by its id) sent again is never taken a second time: the page
		 * may not have heard the first answer.
		 */
		async submit(
			request: LocalSendRequest,
			options: LocalSubmitOptions = {},
		): Promise<LocalQueueOutcome> {
			const id = request.messageId;
			if (!id) return takeOnce(request, options);
			const under = taking.get(id);
			if (under) return under;
			const already = takenBefore(request.chatId, id, request.clientTurnId);
			if (already) return already;
			const answer = takeOnce(request, options).finally(() =>
				taking.delete(id),
			);
			taking.set(id, answer);
			return answer;
		},
		/**
		 * A started turn in the chat has ended (completed, failed or stopped):
		 * the next message starts. Stop ends the running turn only and keeps the
		 * queue, as in a cloud chat (queued-user-messages.ts, stopTurnKeepingQueue).
		 */
		async turnEnded(chatId: string) {
			busy.delete(chatId);
			inTurn.delete(chatId);
			await pump();
		},
		/** Starts what waits where the chat is idle (also the safety net behind `turnEnded`, and a restart's resume). */
		pump,
		/** The chat's waiting messages, for the page to show. */
		waiting: (chatId: string) => store.queueList(chatId),
		/** Edit: the waiting message's new text. False when it no longer waits. */
		edit(chatId: string, messageId: string, text: string) {
			const entry = waitingOf(chatId, messageId);
			if (!entry || !text.trim()) return false;
			store.queueUpdate({ ...entry, text });
			return true;
		},
		/** Send now (with the text as edited, if it was). False when it no longer waits. */
		release(chatId: string, messageId: string, text?: string) {
			const entry = waitingOf(chatId, messageId);
			if (!entry) return false;
			store.queueUpdate({
				...entry,
				...(text?.trim() ? { text } : {}),
				released: true,
			});
			tellTurn(chatId);
			return true;
		},
		/** The released messages a running turn may take now, first to send first. */
		released: (chatId: string) =>
			store.queueList(chatId).flatMap((entry) => {
				const message = entry.released ? steered(entry) : null;
				return message ? [message] : [];
			}),
		/** A running turn has the message: it no longer waits. */
		taken(chatId: string, messageId: string) {
			if (!waitingOf(chatId, messageId)) return;
			nowInTurn(chatId, messageId);
			store.queueRemove(messageId);
		},
		/** A running turn asks to be told when a message is released; returns the way out. */
		onRelease(chatId: string, listener: () => void) {
			takers.set(chatId, listener);
			return () => {
				if (takers.get(chatId) === listener) takers.delete(chatId);
			};
		},
	};
}
