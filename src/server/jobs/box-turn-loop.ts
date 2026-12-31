import { ApiTurnCancelled } from "#/domain/api-turn-failure";
import { SessionItemId } from "#/domain/ids";
import { MAX_WORKFLOW_MODEL_STEPS } from "#/domain/model-workflow";
import {
	ABANDONED_TURN_MESSAGE,
	CLAUDE_ROOM_GIVEN_UP_MESSAGE,
	isCertainStartRefusal,
	isClaudeRunnerBusy,
	isEdgeOutage,
	isTransientInfrastructureFailure,
	MACHINE_CANNOT_START_MESSAGE,
	shouldRetryStep,
	stepRetryDelayMs,
} from "#/domain/turn-interruption";
import { withoutStartingMachine } from "#/domain/turn-machine-status";
import type { ApiTurn } from "../adapters/api-turns";
import {
	isCutConnection,
	isPlatformRestart,
} from "../adapters/freestyle/provider-retry";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { runApiTurn } from "./api-turn";
import { TurnBoxLeaseLost, type TurnBoxTurnSession } from "./turn-box-client";
import type { TurnPorts } from "./turn-ports";

/**
 * The loop that runs one claimed turn step after step outside a Durable
 * Object, shared by a turn runner box (box-runner.ts) and a user's own
 * computer (device-runner.ts). Kept apart from box-runner.ts, which starts a
 * box when it is the entry point: a bundle that imports this never does.
 */

/** A step that throws is run again this many times before the turn is failed. */
export const MAX_BOX_STEP_RETRIES = 3;

/** The waits before a claimed turn's history is asked for again. */
const HISTORY_RETRY_MS = [1_000, 3_000] as const;

/**
 * A claimed turn's history, asked for again when that fails: no step runs yet
 * that would retry it, and letting go here leaves the chat "working" until the
 * lease lapses. The last failure is thrown as it is, for the box's log.
 */
export async function loadTurnHistory(
	session: Pick<TurnBoxTurnSession, "history">,
	pause: (ms: number) => Promise<unknown> = (ms) =>
		new Promise((done) => setTimeout(done, ms)),
) {
	for (const wait of HISTORY_RETRY_MS) {
		try {
			return await session.history();
		} catch (error) {
			if (
				error instanceof TurnBoxLeaseLost ||
				error instanceof ApiTurnCancelled
			)
				throw error;
			await pause(wait);
		}
	}
	return session.history();
}

/**
 * Runs one claimed turn to its end. `runApiTurn` returns "continue" when the
 * turn goes on after a step (a fallback route took over); then the turn is
 * read again. A turn taken over from a dead box starts as a resumed step: it
 * closes the tool calls the box left unanswered instead of repeating them.
 * The dependencies are required: the box supplies edge-backed ones
 * (`edgeTurnDeps`), a test supplies fakes.
 */
export async function runBoxTurn(
	machines: WorkspaceMachines,
	claimed: ApiTurn,
	deps: {
		readonly run: typeof runApiTurn;
		/** The turn again, or null when it is no longer this lease's (stopped, finished, taken over). */
		readonly reread: (
			turnId: string,
			leaseId: string,
			/** "failed": a step threw, so ask the edge whether the lease is still ours. */
			why?: "next-step" | "failed",
		) => Promise<ApiTurn | null>;
		/** Fails the turn (it kept failing); true when this lease still held it. */
		readonly abandon: (
			turnId: string,
			leaseId: string,
			/** What the chat says: a turn never ends in silence. */
			message: string,
		) => Promise<boolean>;
		readonly pause?: (ms: number) => Promise<void>;
		/** Aborts when the person pressed Stop: the running step and any wait end at once. */
		readonly stopped?: AbortSignal;
		/** Ends a stopped turn no step is running for; false when this lease no longer held it. */
		readonly settleStopped?: (turn: ApiTurn) => Promise<boolean>;
	},
) {
	const { run, reread, abandon } = deps;
	const stopped = deps.stopped ?? new AbortController().signal;
	const endStopped = async (last: ApiTurn) =>
		(await deps.settleStopped?.(last).catch(() => false))
			? "cancelled"
			: "unavailable";
	const pause =
		deps.pause ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
	const leaseId = claimed.lease_id;
	if (!leaseId) return "unavailable";
	let turn = claimed;
	let resumed = (claimed.run_attempts ?? 0) > 0;
	let failures = 0;
	let firstFailureAt = 0;
	let certainRefusals = 0;
	for (let index = 1; ; ) {
		try {
			const outcome = await run(machines, turn, {
				index,
				signal: stopped,
				limitReached: index > MAX_WORKFLOW_MODEL_STEPS,
				resumed,
				startedAt: Date.now(),
			});
			if (outcome !== "continue") return outcome;
			failures = 0;
			firstFailureAt = 0;
			certainRefusals = 0;
			index++;
			resumed = false;
		} catch (error) {
			// The turn was lost to another owner, stopped, or finished: nothing to retry.
			const current = stopped.aborted
				? null
				: await reread(turn.id, leaseId, "failed").catch(() => null);
			// Stopped (reading it again may be how this box learned of it): no step
			// is left to say so, and the chat would show it running.
			if (stopped.aborted) return endStopped(turn);
			if (!current) throw error;
			// An infrastructure failure (the coordinator, the edge, a cut
			// connection) is waited out with backoff, never settled as failed.
			const transient =
				isTransientInfrastructureFailure(error) ||
				isCutConnection(error) ||
				isPlatformRestart(error) ||
				isEdgeOutage(error);
			const now = Date.now();
			if (++failures === 1 || !firstFailureAt) firstFailureAt = now;
			certainRefusals = isCertainStartRefusal(error) ? certainRefusals + 1 : 0;
			if (
				!shouldRetryStep({
					transient,
					failures,
					firstFailureAt,
					now,
					certainRefusals,
					waitingForRoom: isClaudeRunnerBusy(error),
				})
			) {
				console.warn("Box turn kept failing; turn abandoned.", {
					index,
					transient,
				});
				await abandon(
					turn.id,
					leaseId,
					certainRefusals
						? MACHINE_CANNOT_START_MESSAGE
						: isClaudeRunnerBusy(error)
							? CLAUDE_ROOM_GIVEN_UP_MESSAGE
							: ABANDONED_TURN_MESSAGE,
				).catch(() => false);
				throw error;
			}
			console.warn("Box step failed; retrying.", {
				index,
				cause: error instanceof Error ? error.name : "unknown",
			});
			await untilStopped(
				pause(transient ? stepRetryDelayMs(failures) : 5_000 * failures),
				stopped,
			);
			resumed = true;
		}
		const next = stopped.aborted ? null : await reread(turn.id, leaseId);
		if (stopped.aborted) return endStopped(turn);
		if (!next) return "unavailable";
		turn = next;
	}
}

/** Resolves with `wait`, or as soon as the turn is stopped. */
function untilStopped(wait: Promise<void>, stopped: AbortSignal) {
	if (stopped.aborted) return Promise.resolve();
	return new Promise<void>((resolve, reject) => {
		const stop = () => resolve();
		stopped.addEventListener("abort", stop, { once: true });
		wait
			.then(resolve, reject)
			.finally(() => stopped.removeEventListener("abort", stop));
	});
}

/** The turn row a step runs on, from the claim's identity and the edge's saved history. */
export function turnFromSession(
	session: TurnBoxTurnSession,
	history: { messages: ApiTurn["messages"]; items: ApiTurn["items"] },
): ApiTurn {
	const turn = session.turn;
	return {
		id: turn.id,
		session_id: turn.session_id,
		user_id: turn.user_id,
		connection_id: turn.connection_id,
		connection_revision: turn.connection_revision,
		model_id: turn.model_id,
		state: "running",
		messages: history.messages,
		items: history.items,
		// The turn runs on its own items (the chat's earlier ones stay at the
		// edge), as in a chat's Durable Object.
		...(session.itemsFrom ? { items_from: session.itemsFrom } : {}),
		lease_id: turn.lease_id,
		settings: turn.settings,
		failover: turn.failover,
		run_attempts: turn.run_attempts,
	};
}

/** `runBoxTurn`'s dependencies over a claimed turn's edge session: no database. */
export function edgeTurnDeps(
	session: TurnBoxTurnSession,
	ports: TurnPorts,
	run: typeof runApiTurn = runApiTurn,
) {
	// Stop reaches the session (pushed over its socket, or in a renewal's
	// answer): the turn's step and waits hear it from here.
	const stop = new AbortController();
	session.onCancel = () => stop.abort(new ApiTurnCancelled());
	if (session.wasStopped?.()) session.onCancel();
	return {
		stopped: stop.signal,
		settleStopped: async (turn: ApiTurn) => {
			// The edge may refuse a stopped turn its history: what this box holds is enough.
			const { items } = session.savedHistory() ?? turn;
			return (
				(await session.finalize("cancelled", withoutStartingMachine(items))) !==
				null
			);
		},
		run: ((machines, turn, step) =>
			run(machines, turn, step, ports)) as typeof runApiTurn,
		reread: async (
			_turnId: string,
			_leaseId: string,
			why?: "next-step" | "failed",
		) => {
			try {
				// What this box last saved is the turn's history (nobody else
				// writes it under this lease): no request between steps. After a
				// failed step the edge is asked (lease lost or stopped ends it).
				const history =
					(why !== "failed" ? session.savedHistory() : null) ??
					(await session.history());
				return turnFromSession(session, history);
			} catch (error) {
				// Lease lost (409/401), stopped, or the edge is unreachable.
				if (
					error instanceof TurnBoxLeaseLost ||
					error instanceof ApiTurnCancelled
				)
					return null;
				throw error;
			}
		},
		abandon: async (turnId: string, _leaseId: string, message: string) => {
			try {
				const history = await session.history();
				const id = SessionItemId(`${turnId}:lost`);
				return (
					(await session.finalize("failed", [
						...history.items.filter((item) => item.id !== id),
						{ kind: "error", id, message },
					])) !== null
				);
			} catch {
				return false;
			}
		},
	};
}
