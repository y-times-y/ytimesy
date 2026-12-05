/**
 * Breadth-first exhaustive exploration of a small protocol model: every
 * interleaving of its atomic steps up to the reachable state space (or a
 * depth bound). Because the search is breadth first, the first violation it
 * finds has a shortest trace, which the invariant tests assert word for word.
 *
 * TLA+'s TLC would do the same job; it is not installed here and the models
 * are small enough that a plain explorer in the test runner is cheaper to
 * keep green than a Java toolchain in CI.
 */
export type ModelStep<S> = { label: string; next: S };

export type ProtocolModel<S> = {
	initial: S;
	steps: (state: S) => ModelStep<S>[];
	/** A short name per violated invariant, or an empty list. */
	violations: (state: S) => string[];
};

export type Exploration = {
	statesVisited: number;
	/** The shortest trace (step labels) to the first state violating each invariant. */
	shortestViolation: Map<string, string[]>;
	/** True when every reachable state was visited (no depth cut). */
	complete: boolean;
};

export function exploreAllInterleavings<S>(
	model: ProtocolModel<S>,
	maxDepth = 64,
): Exploration {
	const key = (state: S) => JSON.stringify(state);
	const parent = new Map<string, { from: string; label: string } | null>();
	parent.set(key(model.initial), null);
	const shortestViolation = new Map<string, string[]>();
	let frontier: S[] = [model.initial];
	let complete = true;
	for (let depth = 0; frontier.length; depth++) {
		const next: S[] = [];
		for (const state of frontier) {
			const id = key(state);
			for (const violation of model.violations(state))
				if (!shortestViolation.has(violation))
					shortestViolation.set(violation, traceTo(parent, id));
			if (depth >= maxDepth) {
				complete = false;
				continue;
			}
			for (const step of model.steps(state)) {
				const nextId = key(step.next);
				if (parent.has(nextId)) continue;
				parent.set(nextId, { from: id, label: step.label });
				next.push(step.next);
			}
		}
		frontier = next;
	}
	return { statesVisited: parent.size, shortestViolation, complete };
}

function traceTo(
	parent: Map<string, { from: string; label: string } | null>,
	id: string,
) {
	const labels: string[] = [];
	for (let at = parent.get(id); at; at = parent.get(at.from))
		labels.unshift(at.label);
	return labels;
}
