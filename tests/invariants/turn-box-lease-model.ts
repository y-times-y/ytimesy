import type { ModelStep, ProtocolModel } from "./bounded-explorer";

/**
 * Abstract model of a box turn's lease (src/server/adapters/api-turns.ts):
 * claimApiTurn, RENEW_TURN_LEASE_SQL, checkpointApiTurn, finalizeApiTurn,
 * cancelApiTurn and the sweep expireApiTurnLeases, whose three statements
 * (requeueInterruptedBoxTurns, settleStoppedAbandonedTurns, then the failing
 * update) each run in their own implicit transaction with their own now().
 *
 * One step is one SQL statement (atomic in Postgres) or one tick of the
 * database clock. Every predicate is the statement's own WHERE clause. Time:
 * a tick is 15 s of database clock, so `age >= STALE_AGE` is the 45 s
 * `heartbeat_at < now()-interval '45 seconds'`; boxes' own clocks never
 * appear because every lease comparison uses the database's now().
 *
 * A box that stops acting is a box that died, hung or lost its network; a
 * box acting again later is a returning zombie. Renewals are split into
 * send and commit so a hung renewal can land at any later moment.
 */
export const STALE_AGE = 3;
/** MAX_BOX_TURN_TAKEOVERS is 10; two keeps the space small and still lets a takeover happen twice. */
export const MAX_TAKEOVERS = 2;

type RowState = "queued" | "running" | "completed" | "failed" | "cancelled";

export type BoxLeaseState = {
	row: {
		state: RowState;
		lease: number | null;
		age: number;
		cancel: boolean;
		attempts: number;
	};
	boxes: { held: number | null; renewInFlight: number | null }[];
	issued: number;
	/** The sweep's next statement: 0 requeue, 1 settle stopped, 2 fail stale. */
	sweep: 0 | 1 | 2;
	settles: number;
	events: string[];
};

export function boxLeaseModel(options: {
	/** The sweep's three statements in one transaction (one now()): the candidate fix. */
	sweepInOneTransaction: boolean;
	boxes?: number;
}): ProtocolModel<BoxLeaseState> {
	const initial: BoxLeaseState = {
		row: { state: "queued", lease: null, age: 0, cancel: false, attempts: 0 },
		boxes: Array.from({ length: options.boxes ?? 2 }, () => ({
			held: null,
			renewInFlight: null,
		})),
		issued: 0,
		sweep: 0,
		settles: 0,
		events: [],
	};
	return {
		initial,
		steps: (state) => [
			...state.boxes.flatMap((_, box) => boxSteps(state, box)),
			...clockAndUserSteps(state),
			...sweepSteps(state, options.sweepInOneTransaction),
		],
		violations: (state) => state.events.filter((e) => e.startsWith("!")),
	};
}

const clone = (state: BoxLeaseState): BoxLeaseState =>
	JSON.parse(JSON.stringify(state));
const flag = (state: BoxLeaseState, event: string) => {
	if (!state.events.includes(event))
		state.events = [...state.events, event].sort();
};
const fresh = (row: BoxLeaseState["row"]) => row.age < STALE_AGE;

/** The fence every box write repeats: id, lease, running, not cancelled, fresh. */
function ownsTurn(row: BoxLeaseState["row"], lease: number) {
	return (
		row.state === "running" && row.lease === lease && !row.cancel && fresh(row)
	);
}

function noteAcceptedWrite(state: BoxLeaseState, lease: number) {
	if (lease !== state.issued) flag(state, "!write-by-superseded-lease");
}

function boxSteps(
	state: BoxLeaseState,
	box: number,
): ModelStep<BoxLeaseState>[] {
	const me = state.boxes[box];
	if (!me) return [];
	const name = `box ${"AB"[box]}`;
	const steps: ModelStep<BoxLeaseState>[] = [];
	if (me.held === null) {
		if (state.row.state === "queued" && !state.row.cancel) {
			const next = clone(state);
			next.issued += 1;
			next.row = { ...next.row, state: "running", lease: next.issued, age: 0 };
			next.boxes[box] = { held: next.issued, renewInFlight: null };
			steps.push({
				label: `${name} claims the turn (lease ${next.issued})`,
				next,
			});
		}
		return steps;
	}
	const lease = me.held;
	if (me.renewInFlight === null) {
		const next = clone(state);
		(next.boxes[box] as { renewInFlight: number | null }).renewInFlight = lease;
		steps.push({ label: `${name} sends a renewal (it may hang)`, next });
	} else {
		const next = clone(state);
		const renewing = me.renewInFlight;
		(next.boxes[box] as { renewInFlight: number | null }).renewInFlight = null;
		if (ownsTurn(next.row, renewing)) {
			if (!fresh(state.row)) flag(next, "!stale-lease-revived");
			next.row.age = 0;
			noteAcceptedWrite(next, renewing);
		}
		steps.push({ label: `${name}'s renewal reaches the database`, next });
	}
	{
		const next = clone(state);
		if (ownsTurn(next.row, lease)) noteAcceptedWrite(next, lease);
		else next.boxes[box] = { held: null, renewInFlight: null };
		steps.push({ label: `${name} writes a checkpoint`, next });
	}
	{
		const next = clone(state);
		const row = next.row;
		if (row.state === "running" && row.lease === lease && fresh(row)) {
			noteAcceptedWrite(next, lease);
			row.state = row.cancel ? "cancelled" : "completed";
			next.settles += 1;
			if (next.settles > 1) flag(next, "!settled-twice");
		}
		next.boxes[box] = { held: null, renewInFlight: null };
		steps.push({ label: `${name} finalizes the turn`, next });
	}
	return steps;
}

function clockAndUserSteps(state: BoxLeaseState): ModelStep<BoxLeaseState>[] {
	const steps: ModelStep<BoxLeaseState>[] = [];
	if (state.row.state === "running" && state.row.age < STALE_AGE) {
		const next = clone(state);
		next.row.age += 1;
		steps.push({ label: "15 s pass with no renewal", next });
	}
	if (!state.row.cancel && ["queued", "running"].includes(state.row.state)) {
		const next = clone(state);
		next.row.cancel = true;
		if (next.row.state === "queued") {
			next.row.state = "cancelled";
			next.settles += 1;
		}
		steps.push({ label: "the user presses Stop", next });
	}
	return steps;
}

function requeue(state: BoxLeaseState) {
	const row = state.row;
	if (
		row.state === "running" &&
		!row.cancel &&
		row.attempts < MAX_TAKEOVERS &&
		!fresh(row)
	) {
		row.state = "queued";
		row.attempts += 1;
	}
}
function settleStopped(state: BoxLeaseState) {
	const row = state.row;
	if (row.state === "running" && row.cancel && !fresh(row)) {
		row.state = "cancelled";
		state.settles += 1;
	}
}
function failStale(state: BoxLeaseState) {
	const row = state.row;
	if (row.state === "running" && !fresh(row)) {
		if (row.cancel) flag(state, "!stopped-turn-failed");
		else if (row.attempts < MAX_TAKEOVERS)
			flag(state, "!recoverable-turn-failed");
		row.state = "failed";
		state.settles += 1;
	}
}

function sweepSteps(
	state: BoxLeaseState,
	oneTransaction: boolean,
): ModelStep<BoxLeaseState>[] {
	const next = clone(state);
	if (oneTransaction) {
		requeue(next);
		settleStopped(next);
		failStale(next);
		return [{ label: "the lease sweep runs (one transaction)", next }];
	}
	if (state.sweep === 0) {
		requeue(next);
		next.sweep = 1;
		return [{ label: "the sweep requeues stale box turns", next }];
	}
	if (state.sweep === 1) {
		settleStopped(next);
		next.sweep = 2;
		return [{ label: "the sweep settles stopped stale turns", next }];
	}
	failStale(next);
	next.sweep = 0;
	return [{ label: "the sweep fails stale running turns", next }];
}
