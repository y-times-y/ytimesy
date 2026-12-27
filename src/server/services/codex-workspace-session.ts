import type { AgentConnection } from "#/domain/agent-connection";
import type { OpenCommands } from "#/domain/background-command";
import type { CodexUsage } from "#/domain/codex-usage";
import type { ListedModel } from "#/domain/listed-model";
import type { MachineSizeId } from "#/domain/machine-size";
import type { SendBlocker } from "#/domain/send-blocked";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";
import type { TurnPhase } from "#/domain/turn-phase";

export type PublicCodexSession = {
	readonly usage?: CodexUsage;
	readonly snapshotAvailable: boolean;
	readonly workspaceId: string | null;
	readonly agentSessionId: string | null;
	readonly selectedBranch?: string | null;
	readonly connection: AgentConnection;
	readonly models: readonly ListedModel[];
	readonly listedModelId: string;
	/**
	 * A chat on a computer: when that computer last set `listedModelId` (a send
	 * or a pick on any device), so a choice an open page made before gives way.
	 */
	readonly listedModelAt?: number;
	readonly blockedListedModelIds: readonly string[];
	readonly canSend: boolean;
	/** What the server knows stops a send (send-blocked.ts); absent when nothing does. */
	readonly sendBlockers?: readonly SendBlocker[];
	readonly turnStatus: SessionTurnStatus;
	/** What the running turn waits on, when the server knows (live progress only). */
	readonly turnPhase?: TurnPhase;
	/** The browser gets the chat's last turns (transcript-page.ts). */
	readonly items: readonly SessionItem[];
	/** The chat holds turns before `items`; the reader loads them by scrolling up. */
	readonly hasOlderItems?: boolean;
	/**
	 * `device`: this chat's content lives on its computer and a browser or phone
	 * reads it live from there (local-first). Set only for those readers.
	 */
	readonly contentHome?: "device";
	/** A chat this computer keeps: the commands left running in it, by the computer's own record. */
	readonly openCommands?: OpenCommands;
};

export type CodexSessionScope = {
	readonly userId: string;
	readonly projectId?: string;
	readonly sessionId?: string;
	readonly createNew?: boolean;
	/** A new thread's machine size (the Super agent's choice); applied when the chat is created. */
	readonly machineSize?: MachineSizeId;
};

const disconnected: AgentConnection = { status: "disconnected" };

export function emptyCodexSession(
	snapshotAvailable = false,
): PublicCodexSession {
	return {
		snapshotAvailable,
		workspaceId: null,
		agentSessionId: null,
		connection: disconnected,
		models: [],
		listedModelId: "",
		blockedListedModelIds: [],
		canSend: false,
		turnStatus: "idle",
		items: [],
	};
}
