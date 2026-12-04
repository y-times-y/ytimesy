import type { OutgoingStore } from "../../domain/local-outgoing";
import type { CommandJournal } from "../adapters/agent-task-command-receipts";
import type { LocalRoute, LocalSendStore, PortCacheLike } from "./local-send";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * What the desktop app's local chat store (docs/design/local-first-chats.md,
 * phase 1) gives a device turn. Both are optional extras: without them the
 * turn runs exactly as before.
 */
export type LocalTurnHooks = {
	/** The claimed session, wrapped so every write also lands in the local store. Same surface. */
	session(session: TurnBoxTurnSession): TurnBoxTurnSession;
	/** Where this turn's tool calls are journaled (kept across a crash). */
	journal?(session: TurnBoxTurnSession): CommandJournal | undefined;
	/**
	 * A chat's history on this computer, read only by move_to_cloud when the
	 * user moves that chat to the cloud (docs/design/local-first-chats.md, phase 5).
	 */
	readonly history?: {
		items(chatId: string): { position: number; item: unknown }[];
		markMoved?(chatId: string): void;
	};
	/**
	 * What a send from the app's own window needs to start a turn here at once
	 * (phase 2, local-send.ts): the local copy's reads, the route each chat last
	 * ran on, and the cache of reads that do not change between turns.
	 */
	send?: {
		readonly userId: string;
		readonly store: LocalSendStore;
		/** The sealed outbox and queue (and the blobs of queued attachments) in the same store. */
		readonly outgoing: OutgoingStore;
		/** A chat's state, for the queue: whether a turn runs in it. */
		readonly chatState: (chatId: string) => string | null;
		readonly lastRoute: (chatId: string) => LocalRoute | undefined;
		readonly portCache: (chatId: string, serve: boolean) => PortCacheLike;
	};
};
