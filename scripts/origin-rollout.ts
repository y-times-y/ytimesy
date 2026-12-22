/**
 * A blue/green origin release: publish-origin.ts --rolling walks the servers
 * through the rollout parameter (the update script on each server reads it:
 * infra/origin/user-data.sh), waiting for each to report the release healthy.
 */

export type SwapStep = {
	/** The rollout parameter's value for this step. */
	readonly rollout: string;
	/** A server that must report the release healthy before the next step. */
	readonly waitFor?: string;
	/** Seconds to let the tunnel settle before the next step. */
	readonly settleSeconds?: number;
};

/**
 * Blue/green across the servers: each takes the release while out of the
 * tunnel (the others serve what they run), then the traffic moves to it before
 * the next server leaves. For servers a and b: a out, then both in the tunnel
 * for a moment (a has rejoined), then b out, then "*" (b rejoins). In that
 * moment two builds serve, so a page can ask the other build for its files:
 * each server finds them on disk (earlier releases) or in the release bucket
 * (the next one, uploaded before the first step).
 */
export function swapSteps(instanceIds: readonly string[]): SwapStep[] {
	const ids = [...instanceIds].sort();
	const state = (out?: string) =>
		ids.map((id) => `${id}=${id === out ? "out" : "serve"}`).join(",");
	const steps: SwapStep[] = [];
	for (const [index, id] of ids.entries()) {
		steps.push({ rollout: state(id), waitFor: id });
		// A server that finished rejoins when the next step stops naming it "out".
		if (index < ids.length - 1)
			steps.push({ rollout: state(), settleSeconds: 10 });
	}
	steps.push({ rollout: "*" });
	return steps;
}

/**
 * The servers whose log lines say `release` is healthy or failed its health
 * check. A line counts when it ends with the instance id in brackets (the
 * update script's log); a server on the old script names none and never counts.
 */
export function acceptedBy(
	lines: readonly string[],
	release: string,
): { healthy: Set<string>; failed: Set<string> } {
	const healthy = new Set<string>();
	const failed = new Set<string>();
	for (const line of lines) {
		const instance = line.match(/\[(i-[0-9a-z]+)\]\s*$/)?.[1];
		if (!instance) continue;
		if (line.includes(`release ${release} is healthy`)) healthy.add(instance);
		if (line.includes(`release ${release} failed its health check`))
			failed.add(instance);
	}
	return { healthy, failed };
}
