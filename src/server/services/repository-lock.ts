/**
 * Shell lines that let one command at a time do `name` in a repository on a
 * machine: `take` waits up to 30 s for its turn, then fails the command;
 * `release` ends it, as does the command's own exit. A lock left by a killed
 * command expires. `$common` must hold the repository's git directory.
 *
 * The shell makes the lock file itself (`set -C` refuses one that exists): the
 * `mkdir` of Ubuntu 26.04 can tell two commands at once that each made the same
 * folder, which let two of them into the repository together.
 */
export function repositoryLock(name: string) {
	return {
		take: [
			`lock="$common/ytimesy-${name}.lockfile"`,
			"waited=0",
			'until (set -C; : >"$lock") 2>/dev/null; do',
			'  [ -z "$(find "$lock" -maxdepth 0 -mmin +2 2>/dev/null)" ] || rm -f "$lock"',
			"  waited=$((waited + 1))",
			`  [ "$waited" -lt 300 ] || { echo "another command still holds the repository (${name})" >&2; exit 1; }`,
			"  sleep 0.1",
			"done",
			`trap 'rm -f "$lock"' EXIT`,
		],
		release: ['rm -f "$lock"', "trap - EXIT"],
	};
}
