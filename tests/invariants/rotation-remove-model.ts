import type { ModelStep, ProtocolModel } from "./bounded-explorer";

/**
 * Removing a subscription account (removeSubscriptionAccount in
 * src/server/adapters/subscription-accounts.ts) while a turn start rotates
 * accounts (prepareTurnAccount → activateSubscriptionAccount).
 *
 * The slot holds the active account; the other accounts wait in
 * subscription_account rows. Activation is one transaction that swaps the
 * slot with a waiting row (the waiting row takes the old slot account's id).
 * Removal is three separate statements: read the slot's account id, then,
 * for a waiting account, delete its row by id.
 */
export type RemoveState = {
	slot: string;
	waiting: string[];
	remover: { pc: "start" | "readSlot" | "done"; slotSeen: string | null };
	activator: "idle" | "done";
	removed: "X";
};

export function removeWhileRotatingModel(): ProtocolModel<RemoveState> {
	return {
		initial: {
			slot: "A",
			waiting: ["X"],
			remover: { pc: "start", slotSeen: null },
			activator: "idle",
			removed: "X",
		},
		steps: (state) => [...removerSteps(state), ...activatorSteps(state)],
		violations: (state) =>
			state.remover.pc === "done" &&
			state.activator === "done" &&
			(state.slot === "X" || state.waiting.includes("X"))
				? ["!removed-account-still-connected"]
				: [],
	};
}

const clone = (s: RemoveState): RemoveState => JSON.parse(JSON.stringify(s));

function removerSteps(state: RemoveState): ModelStep<RemoveState>[] {
	const next = clone(state);
	if (state.remover.pc === "start") {
		next.remover = { pc: "readSlot", slotSeen: state.slot };
		return [
			{ label: `the person removes X; the slot reads ${state.slot}`, next },
		];
	}
	if (state.remover.pc === "readSlot") {
		next.remover.pc = "done";
		if (state.remover.slotSeen === "X") {
			// The slot path (activate the next account, then delete X's row) is not modelled.
			return [];
		}
		next.waiting = next.waiting.filter((id) => id !== "X");
		return [{ label: "removal deletes the waiting row with X's id", next }];
	}
	return [];
}

function activatorSteps(state: RemoveState): ModelStep<RemoveState>[] {
	if (state.activator !== "idle") return [];
	const next = clone(state);
	next.activator = "done";
	if (state.waiting.includes("X")) {
		next.waiting = next.waiting.map((id) => (id === "X" ? state.slot : id));
		next.slot = "X";
		return [
			{
				label: "a turn start activates X (X into the slot, A into X's row)",
				next,
			},
		];
	}
	return [{ label: "a turn start finds X gone and keeps A", next }];
}
