import type { SessionDeltaChange, SessionReadToken } from "./session-delta";
import type { SessionItem, SessionTurnStatus } from "./session-item";

/**
 * What the desktop app's `ytimesyDesktop.chats` reads return: a chat's page
 * and deltas from the local store, in the shapes the page already uses for the
 * server's reads (session-delta.ts, transcript-page.ts), so the page's data
 * layer is unchanged (docs/design/local-first-chats.md, phase 2).
 *
 * `local: false` means "read it from the server": this computer holds no copy,
 * the copy is incomplete, or the store is off. The page never treats that as
 * an error.
 */
export type LocalChatMiss = {
	readonly local: false;
	readonly reason: "off" | "absent" | "incomplete";
};

/** The display fields the page last read from the server, kept beside the local copy. */
export type LocalViewFields = Record<string, unknown>;

export type LocalChatListEntry = {
	readonly id: string;
	/** The title from the chat's first message (the same rule the server uses). */
	readonly title: string | null;
	readonly folder?: string;
	readonly branch?: string;
	readonly state: string;
	readonly updatedAt: number;
	readonly itemsRev: number;
	/** The local copy is the whole chat and not marked incomplete: the page may read it. */
	readonly complete: boolean;
};

export type LocalChatList =
	| { readonly available: false }
	| { readonly available: true; readonly chats: readonly LocalChatListEntry[] };

export type LocalChatPage =
	| LocalChatMiss
	| {
			readonly local: true;
			readonly chatId: string;
			/** The page as the server's page read carries it (cut, public). */
			readonly items: readonly SessionItem[];
			readonly hasOlderItems: boolean;
			/** False when `beforeId` is not in the chat (a restore rewrote it): the reader reads again. */
			readonly pageFound: boolean;
			readonly token: SessionReadToken;
			readonly turnStatus: SessionTurnStatus;
			readonly fields: LocalViewFields | null;
			readonly folder?: string;
			readonly branch?: string;
	  };

export type LocalChatSince =
	| LocalChatMiss
	| {
			readonly local: true;
			readonly token: SessionReadToken;
			readonly turnStatus: SessionTurnStatus;
			/** Null: nothing changed. Undefined: it cannot be told exactly; read the page. */
			readonly change: SessionDeltaChange | null | undefined;
			readonly fields: LocalViewFields | null;
			readonly branch?: string;
	  };

export type LocalChatDetail =
	| LocalChatMiss
	| { readonly local: true; readonly json: string | null };

/** What the page tells the store about a chat it just read from the server (display fields only, no transcript). */
export type LocalViewNote = {
	readonly chatId: string;
	readonly fields?: LocalViewFields;
	readonly folder?: string;
	readonly branch?: string;
};
