import type { OutgoingStore } from "../../domain/local-outgoing";
import type { CommandJournal } from "../adapters/agent-task-command-receipts";
import type { LocalThreadSource } from "../services/y-squared-local-deps";
import type { LocalRoute, LocalSendStore, PortCacheLike } from "./local-send";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * What the desktop app's local chat store (docs/design/local-first-chats.md,
 * phase 1) gives a device turn. Both are optional extras: without them the
 * turn runs exactly as before.
 */
export type LocalTurnHooks = {
	/**
	 * Helpers of chats whose content stays here (docs/local-helpers.md): where
	 * their records live and what a helper's own turn reads. The runner builds
	 * `helpers` from it (the link every local turn goes through).
	 */
	helperStore?: {
		readonly storage: import("./local-helpers").LocalHelperStorage;
		readonly items: (chatId: string) => readonly unknown[];
		readonly messages: (chatId: string) => readonly import("ai").ModelMessage[];
		readonly facts: (
			chatId: string,
			placement?: { readonly projectId: string; readonly folder: string },
		) => import("./local-only-ports").LocalOnlyChatFacts;
	};
	/** Set by the runner from `helperStore`: the helper link a turn attaches to. */
	helpers?: import("./local-helper-runner").LocalHelpersLink;
	/** The claimed session, wrapped so every write also lands in the local store. Same surface. */
	session(session: TurnBoxTurnSession): TurnBoxTurnSession;
	/**
	 * Local-first phase 3: this computer's threads, read in full from its store.
	 * A computer's Y² reads them here instead of from the server's rows (the
	 * server holds only a neutral label and a state for such a chat).
	 */
	threads?: LocalThreadSource;
	/** Whether a chat began as a coding agent's session on this computer (its first worktree carries the folder's uncommitted work). */
	importedChat?(chatId: string): boolean;
	/**
	 * Each chat's git branch, decided once before its first turn and kept in
	 * the local store (sealed, on this computer). Absent: the chat's worktree
	 * is the only record (device-workspace.ts, ChatBranchRecord).
	 */
	chatBranch?: import("./device-workspace").ChatBranchRecord;
	/** Where this turn's tool calls are journaled (kept across a crash). */
	journal?(session: TurnBoxTurnSession): CommandJournal | undefined;
	/**
	 * A chat's history on this computer, read only by move_to_cloud when the
	 * user moves that chat to the cloud (docs/design/local-first-chats.md, phase 5).
	 */
	readonly history?: import("./device-move-to-cloud").MoveHistorySource;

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
		/**
		 * The background commands the chat's timeline records as running, its
		 * folder and its model route (local-background-wake.ts); null when none.
		 * Absent in an older app: no command of a chat here wakes it.
		 */
		readonly openBackground?: (
			chatId: string,
			/** Commands known to be watched by other means (Claude Code's own): counted as open. */
			also?: readonly string[],
		) => {
			readonly ids: readonly string[];
			readonly folder: string;
			readonly modelId: string;
		} | null;
		/** Records exits on the chat's command cards (they no longer show as running). */
		readonly closeBackground?: (
			chatId: string,
			exits: readonly import("#/domain/background-command").BackgroundCommandExit[],
		) => void;
		/** Where the chats' wakes are kept, and what waking one needs (local-chat-wakes.ts). Absent in an older app. */
		readonly wakes?: import("./local-chat-wakes").LocalWakeStore &
			Pick<
				import("./local-chat-wakes").LocalChatWakesDeps,
				"route" | "live"
			> & {
				/** The chats used last: their commands are watched again after a restart. */
				readonly recentChats: () => readonly string[];
			};
		/** The chat's row shows this model from now on (its agent changed it). Absent in an older app. */
		readonly noteModel?: (chatId: string, modelId: string) => void;
		readonly lastRoute: (chatId: string) => LocalRoute | undefined;
		readonly portCache: (chatId: string, serve: boolean) => PortCacheLike;
		/**
		 * Local-first phase 3: chats' content stays on this computer. The folder
		 * id is made with a key that never leaves it. Absent: sends carry text.
		 */
		readonly contentFree?: { readonly folderId: (path: string) => string };
		/**
		 * Local-only chats (docs/design/local-only-chats.md): present, a send for a
		 * chat the server holds nothing of runs as a standalone turn. `facts` is
		 * what that turn knows about its chat (the store's, plus a new chat's
		 * placement the send names); it also remembers the placement for the chat's
		 * row, which the turn's first write creates.
		 */
		readonly localOnly?: {
			/** Whether the local-only mode is on: off, only what this computer alone holds runs standalone (local-send.ts, runsLocalOnly). */
			readonly mode?: boolean;
			readonly facts: (
				chatId: string,
				placement?: { readonly projectId: string; readonly folder: string },
			) => import("./local-only-ports").LocalOnlyChatFacts;
			/**
			 * A Super agent's request to another of its project's Super agents
			 * (src/domain/agent-exchange.ts), sent into that chat with `submit`
			 * (the app's own queue). Absent in an older app.
			 */
			/**
			 * Hands over the app's own queue (the same `submit` as agentMessenger's):
			 * a local Super agent starts, messages and retries its project's threads
			 * through it. Absent in an older app.
			 */
			readonly ySquaredSender?: (
				submit: (request: {
					chatId: string;
					text: string;
					modelId: string;
					newChat?: { projectId: string; folder: string };
					/** A steer: the thread's running turn takes it at its next step. */
					released?: true;
				}) => Promise<string>,
				/** Stops a thread's running turn here and resolves once it is over. */
				stop?: (chatId: string) => Promise<true | "not-here">,
			) => void;
			/**
			 * What a chat kept here may ask of its project's other threads
			 * (read_thread and message_thread), over the same `submit`. Absent in an
			 * older app.
			 */
			readonly threadPeers?: (
				submit: (request: {
					chatId: string;
					text: string;
					modelId: string;
					released?: true;
				}) => Promise<string>,
				paid?: import("./local-only-ports").LocalPeerPaid,
			) => import("./local-only-ports").LocalThreadPeers;
			readonly agentMessenger?: (
				submit: (request: {
					chatId: string;
					text: string;
					modelId: string;
					/** The target's first message: opens its chat in this folder's project. */
					newChat?: { projectId: string; folder: string };
				}) => Promise<string>,
			) => import("./local-only-ports").LocalAgentMessenger;
		};
	};
};
