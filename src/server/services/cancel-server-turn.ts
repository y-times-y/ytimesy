import { restUnstartedHelpers } from "../adapters/agent-capacity";
import { descendantAgentSessionMetadata } from "../adapters/agent-sessions";
import { cancelApiTurn } from "../adapters/api-turns";
import { coordinateConversationTurn } from "../adapters/conversation-turn-control";
import { dropMessagesToStoppedHelpers } from "../adapters/server-peer-inbox";
import { abortLiveTurn } from "./live-turn-abort";

/** Persist stop intent first; worker fencing still stops the run when the coordinator is unreachable. */
export async function cancelServerTurn(
	userId: string,
	sessionId: string,
	/** Who or what asked: one of `user-stop`, `archive`, `chat-delete`, `project-remove`, `account-delete`, `codex-session`. Logged, never shown. */
	reason = "unspecified",
) {
	const turns = await cancelApiTurn(userId, sessionId);
	// The only record of who set cancel_requested (2026-11-25: three turns were
	// stopped at once and nothing said by whom).
	for (const turn of turns)
		console.info(
			"turn.cancel_requested",
			JSON.stringify({ turnId: turn.id, sessionId, reason }),
		);
	// A turn running in this process stops at once; elsewhere its chat's
	// object stops it when the cancel below reaches it.
	for (const turn of turns) abortLiveTurn(turn.id);
	await Promise.all(
		turns
			.filter((turn) => turn.lease_id)
			.map((turn) =>
				coordinateConversationTurn("cancel", {
					userId,
					sessionId,
					turnId: turn.id,
					leaseId: turn.lease_id as string,
				}).catch(() => {
					console.warn(
						"Live cancellation delivery failed; durable stop intent remains recorded.",
					);
				}),
			),
	);
}

export type StopOptions = {
	/** A lead cuts its helper's turn short to tell it something: it waits on for what it waited for. */
	readonly interrupting?: boolean;
};

/** Before the turns end: a stopped turn starts the next one with what waits. Stop is never held up by it. */
const dropMessagesTo = (userId: string, helperIds: readonly string[]) =>
	helperIds.length
		? dropMessagesToStoppedHelpers(userId, helperIds).catch((cause: unknown) =>
				console.warn("A stopped helper's messages could not be dropped.", {
					error: cause instanceof Error ? cause.name : "unknown",
				}),
			)
		: Promise.resolve();

/**
 * The person's Stop, whatever model the chat runs on: its own turn first,
 * then every helper still working under it (a stopped helper sends no
 * report, so none starts the chat again).
 */
export async function stopChatAndHelpers(
	userId: string,
	sessionId: string,
	options: StopOptions = {},
) {
	if (!options.interrupting) await dropMessagesTo(userId, [sessionId]);
	await cancelServerTurn(userId, sessionId, "user-stop");
	const helpers = (
		await descendantAgentSessionMetadata(userId, sessionId)
	).filter((child) => child.agentRole);
	await dropMessagesTo(
		userId,
		helpers.map((child) => child.id),
	);
	await Promise.all(
		helpers
			.filter((child) => child.turnStatus === "running")
			.map((child) =>
				cancelServerTurn(userId, child.id, "user-stop-subagent").catch(
					() => {},
				),
			),
	);
	// One still being started has no turn to stop.
	await restUnstartedHelpers(userId, [
		sessionId,
		...helpers.map((child) => child.id),
	]).catch(() => {});
}
