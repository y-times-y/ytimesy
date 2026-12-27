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

/**
 * Moves the servers to a release one at a time, so somebody always answers:
 * every restart of the origin (a release, a rollback, new settings) goes
 * through here. The others are held before `movePointer` moves anything. If a
 * server rejects the release or never reports it, every server is told to
 * serve what it runs, and this throws. With fewer than two servers there is
 * nothing to take turns with: the pointer moves and the server restarts.
 */
export async function rollServers(input: {
	readonly servers: readonly string[];
	readonly movePointer: () => void;
	readonly setRollout: (value: string) => void;
	/** Who reported the release healthy or failed since this started. */
	readonly reports: () => { healthy: Set<string>; failed: Set<string> };
	readonly sleep: (ms: number) => Promise<unknown>;
	readonly now: () => number;
	readonly log?: (line: string) => void;
	readonly waitMs?: number;
	readonly pollMs?: number;
}): Promise<void> {
	const { servers, setRollout, reports, sleep, now } = input;
	if (servers.length < 2) {
		input.movePointer();
		// Last, so no held server applies the release being left in between.
		setRollout("*");
		return;
	}
	const waitMs = input.waitMs ?? 8 * 60_000;
	const healthy = async (server: string) => {
		const deadline = now() + waitMs;
		while (now() < deadline) {
			const seen = reports();
			if (seen.failed.size)
				throw new Error(
					`${[...seen.failed].join(", ")} rejected the release and went back. The other servers keep serving what they run.`,
				);
			if (seen.healthy.has(server)) return;
			await sleep(input.pollMs ?? 5_000);
		}
		throw new Error(
			`${server} did not report the release healthy within ${Math.round(waitMs / 60_000)} minutes. The other servers keep serving what they run; check the origin log.`,
		);
	};
	for (const [index, step] of swapSteps(servers).entries()) {
		setRollout(step.rollout);
		if (index === 0) input.movePointer();
		if (step.waitFor) {
			try {
				await healthy(step.waitFor);
			} catch (error) {
				// Back into the tunnel, and nobody else leaves it.
				setRollout(servers.map((id) => `${id}=serve`).join(","));
				throw error;
			}
			input.log?.(`${step.waitFor} switched.`);
		}
		if (step.settleSeconds) await sleep(step.settleSeconds * 1000);
	}
}
