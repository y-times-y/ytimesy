import type { ModelStep, ProtocolModel } from "./bounded-explorer";

/**
 * Abstract model of handing a claimed turn to its chat's Durable Object
 * (src/server/adapters/turn-start.ts admitQueuedTurnsWith, the admission
 * job's startClaimedTurn in src/server/edge/background-jobs.ts, and
 * ModelConversation.startTurn / claim in src/server/edge/executor.ts).
 *
 * The object's startTurn stores the turn (turn_loop) before it answers; a
 * caller that sees an error (the object was reset by a deploy, the reply was
 * lost) releases the claim (releaseClaimedApiTurn), so the next admission
 * claims it again under a new lease. The object keeps its stored turn and
 * answers a different lease of the same turn with false. Its step claims the
 * row by its stored lease and ends the loop ("unavailable") when the row
 * moved on. No executor ever crashes in this model, so any lease-expiry
 * failure is a turn lost by the hand-off itself.
 *
 * A tick is one minute of database clock; DURABLE_STALE_AGE ticks is the
 * three minutes after which expireApiTurnLeases fails a durable-object turn.
 */
export const DURABLE_STALE_AGE = 3;
/** Bounds the claim, fail, release cycles so the space is finite. */
const MAX_LEASES = 3;

export type HandoffState = {
	row: {
		state: "queued" | "running" | "completed" | "failed";
		lease: number | null;
		age: number;
	};
	objectLease: number | null;
	admitter: { phase: "idle" } | { phase: "calling" | "threw"; lease: number };
	issued: number;
	events: string[];
};

export function objectHandoffModel(options: {
	/** The caller retries once with the same lease before releasing (startQueuedTurnsDirectly); the admission job does not. */
	callerRetriesSameLease: boolean;
}): ProtocolModel<HandoffState> {
	return {
		initial: {
			row: { state: "queued", lease: null, age: 0 },
			objectLease: null,
			admitter: { phase: "idle" },
			issued: 0,
			events: [],
		},
		steps: (state) => {
			const actors = [
				...admitterSteps(state, options.callerRetriesSameLease),
				...objectSteps(state),
			];
			// Fairness: the admission and the object's alarm act within seconds,
			// so a minute passes only once neither has anything left to do.
			return actors.length ? actors : clockSteps(state);
		},
		violations: (state) => state.events.filter((e) => e.startsWith("!")),
	};
}

const clone = (s: HandoffState): HandoffState => JSON.parse(JSON.stringify(s));

function admitterSteps(
	state: HandoffState,
	retries: boolean,
): ModelStep<HandoffState>[] {
	const a = state.admitter;
	if (
		a.phase === "idle" &&
		state.row.state === "queued" &&
		state.issued < MAX_LEASES
	) {
		const next = clone(state);
		next.issued += 1;
		next.row = { state: "running", lease: next.issued, age: 0 };
		next.admitter = { phase: "calling", lease: next.issued };
		return [
			{ label: `admission claims the turn (lease ${next.issued})`, next },
		];
	}
	if (a.phase === "calling") {
		const lease = a.lease;
		const steps: ModelStep<HandoffState>[] = [];
		const answer = (next: HandoffState) => {
			if (next.objectLease === null) {
				next.objectLease = lease;
				return true;
			}
			return next.objectLease === lease;
		};
		{
			const next = clone(state);
			const took = answer(next);
			next.admitter = { phase: "idle" };
			steps.push({
				label: took
					? `the object stores lease ${lease} and answers true`
					: `the object holds lease ${next.objectLease} and answers false for lease ${lease}`,
				next,
			});
		}
		if (state.objectLease === null) {
			const next = clone(state);
			answer(next);
			// With one same-lease retry the object answers true for its own lease.
			next.admitter = retries ? { phase: "idle" } : { phase: "threw", lease };
			steps.push({
				label: retries
					? `the object stores lease ${lease}, the reply is lost, the retry gets true`
					: `the object stores lease ${lease}, then the call fails (reset by a deploy)`,
				next,
			});
		}
		return steps;
	}
	if (a.phase === "threw") {
		const next = clone(state);
		if (next.row.state === "running" && next.row.lease === a.lease)
			next.row = { ...next.row, state: "queued", lease: null };
		next.admitter = { phase: "idle" };
		return [
			{ label: `admission releases lease ${a.lease} (queued again)`, next },
		];
	}
	return [];
}

function objectSteps(state: HandoffState): ModelStep<HandoffState>[] {
	const lease = state.objectLease;
	if (lease === null) return [];
	const next = clone(state);
	const row = next.row;
	if (
		row.state === "running" &&
		row.lease === lease &&
		row.age < DURABLE_STALE_AGE
	) {
		const finish = clone(next);
		next.row.age = 0;
		finish.row.state = "completed";
		finish.objectLease = null;
		return [
			{ label: `the object runs a step under lease ${lease}`, next },
			{
				label: `the object finishes the turn under lease ${lease}`,
				next: finish,
			},
		];
	}
	next.objectLease = null;
	return [
		{
			label: `the object's step finds lease ${lease} gone and ends its loop`,
			next,
		},
	];
}

function clockSteps(state: HandoffState): ModelStep<HandoffState>[] {
	const steps: ModelStep<HandoffState>[] = [];
	if (state.row.state === "running" && state.row.age < DURABLE_STALE_AGE) {
		const next = clone(state);
		next.row.age += 1;
		steps.push({ label: "a minute passes with no renewal", next });
	}
	if (state.row.state === "running" && state.row.age >= DURABLE_STALE_AGE) {
		const next = clone(state);
		next.row.state = "failed";
		if (!next.events.includes("!handed-off-turn-failed"))
			next.events = [...next.events, "!handed-off-turn-failed"];
		steps.push({
			label: "the lease sweep fails the turn (worker disconnected)",
			next,
		});
	}
	return steps;
}
