/**
 * A forked chat opens at once with its copied conversation; its VM is copied
 * after, by a background job. The journal (a command receipt on the fork)
 * exists only while that copy is pending or failed: it holds the fork's
 * queued turns back and lets the user retry.
 */
export const CONVERSATION_FORK_REQUEST_ID = "conversation-fork";

/**
 * Starting a new fork is off unless YTIMESY_CONVERSATION_FORK_ENABLED=1:
 * copying a VM for a fork failed in production (2026-11-16) and the user
 * sees only a generic error. A fork already made can still be retried.
 */
export function conversationForkEnabled(
	env: { readonly YTIMESY_CONVERSATION_FORK_ENABLED?: string } = process.env,
): boolean {
	return env.YTIMESY_CONVERSATION_FORK_ENABLED === "1";
}

export const CONVERSATION_FORK_UNAVAILABLE =
	"Forking a chat is temporarily unavailable.";

/**
 * A copy still "preparing" after this long was interrupted: its job stops
 * after 15 minutes (a Durable Object alarm's limit).
 */
export const CONVERSATION_FORK_STALE_SECONDS = 16 * 60;

export type ConversationForkJournal = {
	readonly state: "preparing" | "failed";
	readonly sourceSessionId: string;
	readonly messageId: string;
	readonly branch: string;
	/** Each retry is a new attempt; an older attempt's writes are ignored. */
	readonly attempt: number;
	readonly message?: string;
	/** A failed attempt's VM that could not be deleted; the next attempt deletes it first. */
	readonly leftoverVm?: string;
};

export type ConversationForkStatus =
	| { readonly state: "preparing" }
	| { readonly state: "failed"; readonly message: string };

/** What the fork's chat shows: null once its VM is ready (no journal). */
export function conversationForkStatus(
	journal: ConversationForkJournal | null,
	updatedAt: Date | null,
	now: number,
): ConversationForkStatus | null {
	if (!journal) return null;
	if (journal.state === "failed")
		return {
			state: "failed",
			message: journal.message ?? "Couldn't fork this chat. Try again.",
		};
	if (
		updatedAt &&
		now - updatedAt.getTime() > CONVERSATION_FORK_STALE_SECONDS * 1000
	)
		return {
			state: "failed",
			message: "Preparing the fork stopped. Try again.",
		};
	return { state: "preparing" };
}

export const FORK_OF_LOCAL_CHAT_REFUSAL =
	"This chat ran on a computer; its fork can't go to the cloud. Fork it while it is on that computer.";
export const FORK_COMPUTER_REMOVED_REFUSAL =
	"The computer this chat ran on was removed, so it can't be forked.";

export type ForkPlacement =
	| { readonly kind: "cloud" }
	| {
			readonly kind: "device";
			readonly deviceId: string;
			readonly folder: string | null;
	  }
	| { readonly kind: "refused"; readonly message: string };

/**
 * Where a fork runs. Local chat content never reaches a cloud model, so a
 * fork of a chat on a computer follows it: same computer and folder (its own
 * worktree and branch are made at its first turn, like any local chat), local
 * models only, private and withdrawn from training. A chat that ran a turn
 * on a computer but now sits in the cloud, or whose computer was removed, is
 * refused rather than forked into the cloud. Offline is fine: the turn waits.
 */
export function forkPlacement(source: {
	readonly executionPlace: "cloud" | "device" | null;
	readonly deviceId: string | null;
	readonly folder: string | null;
	readonly everRanOnDevice: boolean;
	readonly deviceAvailable: boolean;
}): ForkPlacement {
	if (source.executionPlace === "device") {
		if (!source.deviceId || !source.deviceAvailable)
			return { kind: "refused", message: FORK_COMPUTER_REMOVED_REFUSAL };
		return { kind: "device", deviceId: source.deviceId, folder: source.folder };
	}
	if (source.everRanOnDevice)
		return { kind: "refused", message: FORK_OF_LOCAL_CHAT_REFUSAL };
	return { kind: "cloud" };
}
