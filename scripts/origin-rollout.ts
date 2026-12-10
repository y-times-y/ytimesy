/**
 * A rolling origin release: the servers take a new release one at a time, so
 * the others keep serving. publish-origin.ts --rolling writes the instance ids
 * allowed to apply it into the rollout parameter, adds one server per wave
 * and waits for each to report the release healthy before the next (the update
 * script on each server reads that parameter: infra/origin/user-data.sh).
 */

/** The rollout parameter's values in order: one more server each time, then "*". */
export function rolloutWaves(instanceIds: readonly string[]): string[] {
	const ids = [...instanceIds].sort();
	return [...ids.map((_, index) => ids.slice(0, index + 1).join(",")), "*"];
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
