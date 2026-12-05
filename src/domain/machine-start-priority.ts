import { PLATFORM_LIMITS } from "./platform-limits";

/**
 * Who waits on a refused machine start: a person's chat, work no person is
 * looking at (a helper on a shared machine, a Y² or canary chat), or a
 * writer helper's own fork.
 */
export type MachineStartRequester = "chat" | "background" | "writer";

export function machineStartRequester(session: {
	readonly agentRole: string | null;
	readonly taskPlacement: string | null;
	readonly chatRole: string | null;
}): MachineStartRequester {
	if (session.agentRole === "writer" && session.taskPlacement !== "shared")
		return "writer";
	if (session.agentRole !== null || session.chatRole !== null)
		return "background";
	return "chat";
}

function startRetryTier(requester: MachineStartRequester, watched: boolean) {
	if (requester === "writer") return PLATFORM_LIMITS.startRetryWriterFork;
	if (requester === "chat" && watched)
		return PLATFORM_LIMITS.startRetryWatchedChat;
	return PLATFORM_LIMITS.startRetryChat;
}

/** Wait before the n-th (1-based) consecutive retry of a step whose machine start was refused. */
export function machineStartRetryDelayMs(input: {
	readonly attempt: number;
	readonly requester: MachineStartRequester;
	readonly watched: boolean;
	/** The user's running machines; null when unknown. */
	readonly userRunning: number | null;
}): number {
	const tier = startRetryTier(input.requester, input.watched);
	const exponent = Math.max(0, Math.min(input.attempt - 1, 10));
	const delay = Math.min(
		tier.baseSeconds * 1_000 * 2 ** exponent,
		tier.capSeconds * 1_000,
	);
	const busyUser =
		input.userRunning !== null &&
		input.userRunning >= PLATFORM_LIMITS.userRunningHard;
	return busyUser ? delay * PLATFORM_LIMITS.startRetryBusyUserFactor : delay;
}
