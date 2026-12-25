/**
 * Shell lines that let one command at a time do `name` in a repository on a
 * machine: `take` waits up to 30 s for its turn, then fails the command;
 * `release` ends it, as does the command's own exit. A lock left by a killed
 * command expires. `$common` must hold the repository's git directory.
 */
export function repositoryLock(name: string) {
	return {
		take: [
			`lock="$common/ytimesy-${name}.lock"`,
			"waited=0",
			'until mkdir "$lock" 2>/dev/null; do',
			'  [ -z "$(find "$lock" -maxdepth 0 -mmin +2 2>/dev/null)" ] || rmdir "$lock" 2>/dev/null || true',
			"  waited=$((waited + 1))",
			`  [ "$waited" -lt 300 ] || { echo "another command still holds the repository (${name})" >&2; exit 1; }`,
			"  sleep 0.1",
			"done",
			`trap 'rmdir "$lock" 2>/dev/null' EXIT`,
		],
		release: ['rmdir "$lock" 2>/dev/null || true', "trap - EXIT"],
	};
}
