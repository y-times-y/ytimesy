import type { MessageSender } from "./session-item";

/**
 * What a computer keeps about a send it has taken but the server does not
 * hold yet (local-first, docs/local-execution.md "Outbox and queue").
 *
 * - Outbox: the turn already runs here; its registration with the server has
 *   not been answered (the server is unreachable). Kept until the server
 *   answers, across a restart.
 * - Queue: a message sent while a turn runs in the chat (or behind messages
 *   already waiting): it starts here, in order, when the chat is idle.
 *
 * Both are kept sealed in the local store, so a message that never reached
 * the server is never in plain text on disk.
 */

/** A file attached to a queued message: its bytes are a sealed blob of the store. */
export type QueuedAttachment = {
	readonly id: string;
	readonly name: string;
	readonly mediaType: string;
	readonly size: number;
	/** The store's blob hash of the bytes. */
	readonly hash: string;
	readonly lines?: number;
	readonly peek?: string;
};

export type OutboxEntry = {
	readonly chatId: string;
	readonly turnId: string;
	readonly leaseId: string;
	readonly messageId: string;
	readonly startedAt: number;
	readonly text: string;
	/** The local route id. */
	readonly modelId: string;
	readonly variant?: string;
	readonly speed?: "fast";
	/** Registered without the text (local-first phase 3): the chat's content stays on this computer. */
	readonly contentFree?: boolean;
	/** A new chat this send opens: the project and the folder's opaque id. */
	readonly newChat?: { readonly projectId: string; readonly folderId: string };
	/**
	 * The app was killed in this turn: after the server has it, the turn is
	 * finalized there as cancelled (local-settle.ts).
	 */
	readonly interrupted?: true;
	/** The server holds the turn already (it had its grant): only settling is left. */
	readonly registered?: true;
};

export type QueuedSend = {
	readonly chatId: string;
	readonly messageId: string;
	/** The turn id the page chose for the send (kept so the answer and the relay events agree). */
	readonly clientTurnId: string;
	readonly text: string;
	/** Who wrote it; absent on one queued before messages were marked. */
	readonly sentBy?: MessageSender;
	readonly modelId: string;
	readonly variant?: string;
	readonly speed?: "fast";
	readonly suggest?: true;
	readonly attachments?: readonly QueuedAttachment[];
	readonly queuedAt: number;
	/** Send now was pressed: the running turn takes it at its next step, else it starts first. */
	readonly released?: true;
};

/** What the outbox and the queue need from the local store. */
export type OutgoingStore = {
	outboxPut(entry: OutboxEntry): void;
	outboxRemove(turnId: string): void;
	outboxList(): OutboxEntry[];
	queuePut(entry: QueuedSend): void;
	queueList(chatId: string): QueuedSend[];
	queueChats(): string[];
	/** Rewrites a waiting message in its place; nothing when it no longer waits. */
	queueUpdate(entry: QueuedSend): void;
	queueRemove(messageId: string): void;
	/** Where the chat holds an item (a message it already took); null when it does not. */
	positionOfItem?(chatId: string, itemId: string): number | null;
	putBlob(bytes: Uint8Array, mime?: string): string;
	blob(hash: string): Uint8Array | null;
};
