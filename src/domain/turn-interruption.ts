import {
	ClaudeRunnerBusy,
	MachineNotResponding,
	machineFailureRetryable,
	TURN_NOT_STARTED,
} from "./api-turn-failure";
import { CoordinationFailure } from "./conversation-turn-control";

/**
 * The rules that keep infrastructure trouble away from the person (docs/interruption-proofing.md):
 *
 * - a step that fails for an infrastructure reason (the chat's coordinator or
 *   the edge did not answer, a lease renewal timed out, the chat was still
 *   busy) is never settled as failed: it is resumed from its checkpoint,
 *   by its executor, with backoff, for TRANSIENT_RETRY_WINDOW_MS;
 * - any other failing step is resumed GENUINE_STEP_RETRIES times, as before;
 * - the person's own Stop is never retried.
 */
export const TRANSIENT_RETRY_WINDOW_MS = 15 * 60_000;
export const GENUINE_STEP_RETRIES = 3;
/**
 * A turn that has failed this many times in a row is not infrastructure
 * trouble, whatever the clock says. Enough that a watched chat retrying a
 * refused start every 20 s (machine-start-priority.ts) still gets the whole
 * window.
 */
export const MAX_TRANSIENT_ATTEMPTS = 50;
/**
 * A machine start refused for a reason that waiting does not change (the
 * refusal says so: CERTAIN_START_REFUSAL) is tried this many times in a row,
 * about two minutes, then the turn says so. Production 2026-12-24: one was
 * repeated for the whole window while the chat showed nothing.
 */
export const CERTAIN_START_ATTEMPTS = 6;

/**
 * A Claude turn whose runner has no room waits in line this long: room comes
 * when another run ends, and runs can be long. Before, many threads switching
 * to Claude at once failed after 90 s (2026-12-30: 30 turns).
 */
export const CLAUDE_ROOM_WINDOW_MS = 60 * 60_000;

export const CLAUDE_ROOM_GIVEN_UP_MESSAGE =
	"Claude was busy with other threads for an hour, so this did not start. Your work is saved; send it again, or pick another model.";

export function isClaudeRunnerBusy(cause: unknown, depth = 0): boolean {
	if (cause instanceof ClaudeRunnerBusy) return true;
	if (depth > 4 || !(cause instanceof Error)) return false;
	return isClaudeRunnerBusy(cause.cause, depth + 1);
}

/** `reason` of an edge refusal whose cause waiting does not change. */
export const CERTAIN_START_REFUSAL = "start-refused";

/** Shown by a turn that kept failing and was given up. */
export const ABANDONED_TURN_MESSAGE =
	"This step kept being interrupted by the platform, so the turn was stopped. Inspect the workspace before continuing; uncertain tool calls were not replayed.";

export const MACHINE_CANNOT_START_MESSAGE =
	"This chat's cloud machine cannot start. We have been told. Your work is saved; try again later, or continue on your computer.";

/** The edge refused a box's workspace for a reason that waiting does not change. */
export function isCertainStartRefusal(error: unknown): boolean {
	const refused = error as {
		name?: unknown;
		detail?: { reason?: unknown };
	} | null;
	return (
		refused?.name === "TurnBoxVmRefused" &&
		refused.detail?.reason === CERTAIN_START_REFUSAL
	);
}

/** The text names a condition that passes by itself (a limit, a start still finishing, our own hold). */
export function namesPassingCondition(text: string): boolean {
	return (
		OUR_OWN_HOLD.test(text) ||
		MACHINE_REFUSAL_THAT_PASSES.test(text) ||
		MACHINE_START_THAT_PASSES.test(text)
	);
}
const BACKOFF_STEP_MS = 5_000;
const BACKOFF_CAP_MS = 60_000;

/** Reasons a turn's own heartbeat aborts it that are about infrastructure, not the person. */
const TRANSIENT_ABORT_MESSAGES = new Set([
	"Turn heartbeat or coordination service became unavailable.",
	"Conversation coordination lease was lost.",
	"Conversation coordination lease was lost before completion.",
]);

/**
 * The edge answered a box's workspace request 5xx: the machine provider or
 * the edge was briefly unavailable (2026-11-22/23: 4 box turns failed this way).
 */
export function isEdgeOutage(error: unknown) {
	const refused = error as { name?: unknown; status?: unknown } | null;
	return (
		refused?.name === "TurnBoxVmRefused" &&
		typeof refused.status === "number" &&
		refused.status >= 500
	);
}

/**
 * The machine could not start because the provider's account limit, its
 * request limit or our own hourly creation count was hit. All pass as other
 * machines pause or the hour turns, so the step waits and resumes (calm
 * "Starting machine" status) instead of failing the turn.
 */
const MACHINE_REFUSAL_THAT_PASSES =
	/limiting requests|LIMIT_EXCEEDED|too many new machines|resource limit exceeded|workspace storage is nearly full|your workspaces are busy/i;

/**
 * A start that did not finish: the VM never reached running, or reached it
 * and its guest did not answer through the extended readiness window. The
 * step is retried (and the VM restarted or replaced by the start path) rather
 * than failed (production 2026-11-26: "it started but did not answer yet").
 */
const MACHINE_START_THAT_PASSES =
	/started but is not answering|did not become running|stopped before it became running|earlier start of this machine was still finishing|another operation is updating this machine|did not finish resizing|sizing did not complete|workspace environment is being rebuilt|INFRASTRUCTURE_OVERLOADED|start capacity queue|server is at capacity/i;

/**
 * Our own holds (storage nearly full, the user's machines at their limit)
 * are thrown as plain errors, not machine errors, so they are recognised by
 * their fixed wording at any depth of the cause chain.
 */
const OUR_OWN_HOLD =
	/workspace storage is nearly full; your chat is queued|your workspaces are busy; your chat is queued/i;

/** The short message of our own hold found in an error or its causes, or null. */
export function ownHoldMessage(cause: unknown, depth = 0): string | null {
	if (depth > 4 || !(cause instanceof Error)) return null;
	if (OUR_OWN_HOLD.test(cause.message)) return cause.message;
	return ownHoldMessage(cause.cause, depth + 1);
}

export function isMachineRefusalThatPasses(cause: unknown, depth = 0): boolean {
	if (depth === 0 && machineFailureRetryable(cause)) return true;
	if (depth > 4 || !(cause instanceof Error)) return false;
	if (OUR_OWN_HOLD.test(cause.message)) return true;
	const tag = (cause as { _tag?: unknown })._tag;
	if (
		cause.name === "WorkspaceProvisionError" ||
		tag === "WorkspaceProvisionError"
	) {
		const detail = String((cause as { detail?: unknown }).detail ?? "");
		const text = `${cause.message} ${detail}`;
		return (
			MACHINE_REFUSAL_THAT_PASSES.test(text) ||
			MACHINE_START_THAT_PASSES.test(text)
		);
	}
	return isMachineRefusalThatPasses(cause.cause, depth + 1);
}

/** True when retrying the step from its checkpoint is the right answer, whatever the person did not do. */
export function isTransientInfrastructureFailure(cause: unknown): boolean {
	if (cause instanceof CoordinationFailure) return cause.retryable;
	// A chat machine that stayed down through a whole recovery: resumed, not failed.
	if (cause instanceof MachineNotResponding) return true;
	if (isClaudeRunnerBusy(cause)) return true;
	if (cause instanceof Error)
		return (
			cause.message === TURN_NOT_STARTED ||
			TRANSIENT_ABORT_MESSAGES.has(cause.message) ||
			isMachineRefusalThatPasses(cause)
		);
	return false;
}

/** Wait before the n-th (1-based) consecutive retry: 5 s, 10 s, 20 s, 40 s, then 60 s. */
export function stepRetryDelayMs(attempt: number): number {
	const exponent = Math.max(0, Math.min(attempt - 1, 10));
	return Math.min(BACKOFF_STEP_MS * 2 ** exponent, BACKOFF_CAP_MS);
}

/**
 * Whether a step that just failed should run again. `firstFailureAt` is when
 * the current run of consecutive failures began; `failures` counts them.
 */
export function shouldRetryStep(input: {
	transient: boolean;
	failures: number;
	firstFailureAt: number;
	now: number;
	/** How many of the last failures in a row were certain start refusals. */
	certainRefusals?: number;
	/** The last failure was only a Claude turn waiting for room. */
	waitingForRoom?: boolean;
}): boolean {
	if ((input.certainRefusals ?? 0) >= CERTAIN_START_ATTEMPTS) return false;
	if (input.transient)
		return (
			input.failures < MAX_TRANSIENT_ATTEMPTS &&
			input.now - input.firstFailureAt <
				(input.waitingForRoom
					? CLAUDE_ROOM_WINDOW_MS
					: TRANSIENT_RETRY_WINDOW_MS)
		);
	return input.failures <= GENUINE_STEP_RETRIES;
}
