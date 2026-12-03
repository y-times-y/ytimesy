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
	 * What a send from the app's own window needs to start a turn here at once
	 * (phase 2, local-send.ts): the local copy's reads, the route each chat last
	 * ran on, and the cache of reads that do not change between turns.
	 */
	send?: {
		readonly userId: string;
		readonly store: LocalSendStore;
		readonly lastRoute: (chatId: string) => LocalRoute | undefined;
		readonly portCache: (chatId: string, serve: boolean) => PortCacheLike;
	};
};
