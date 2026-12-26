/**
 * Heavy commands on a machine that several agents share take turns. Measured
 * on a real 4 vCPU / 8 GiB VM, 2026-12-25: twelve agents reading and editing
 * at once used 16 MiB and answered in 84 ms, but six type-checks of a
 * mid-size project left 52 MiB free, and a third 3 GiB job ran it out of
 * memory. So helpers share by free memory and only the heavy jobs queue.
 */

/** One `slot-N` file per heavy command that fits; made with the first shared worktree. */
export const HEAVY_SLOTS_DIRECTORY = "/tmp/ytimesy-heavy";
/** The largest ordinary job measured on a 541k-line repo (machine-size-policy.ts) is 3.7 GiB; a type-check is 3.0. */
const JOB_MIB = 3_072;
/** For the system, the agents' tools and the project's own servers. */
const RESERVED_MIB = 1_536;

export function heavySlots(totalMib: number) {
	return Math.max(1, Math.floor((totalMib - RESERVED_MIB) / JOB_MIB));
}

/** Shell lines (`set -e` safe) that open the machine's slots; every Linux user may lock them. */
export const OPEN_HEAVY_SLOTS = `if [ -r /proc/meminfo ] && [ ! -d ${HEAVY_SLOTS_DIRECTORY} ]; then
  total=$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo)
  slots=$(( (\${total:-0} - ${RESERVED_MIB}) / ${JOB_MIB} )); [ "$slots" -ge 1 ] || slots=1
  mkdir -p ${HEAVY_SLOTS_DIRECTORY}; chmod 755 ${HEAVY_SLOTS_DIRECTORY}
  for slot in $(seq "$slots"); do : > "${HEAVY_SLOTS_DIRECTORY}/slot-$slot"; chmod 644 "${HEAVY_SLOTS_DIRECTORY}/slot-$slot"; done
fi`;

/** What may stand before the program: variables, and runners that only start it. */
const LEAD =
	/^(?:\s|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s|(?:time|command|exec|npx|bunx|pnpx)\s|(?:pnpm|yarn|npm|bun)\s+(?:exec|x|dlx)\s|(?:uv|poetry)\s+run\s|python[\d.]*\s+-m\s|timeout\s+(?:-\S+\s+)*\S+\s|--\s)+/;
/**
 * A package manager's own flags (which package, which folder), before its
 * command. A value never starts with "-", so each flag matches one way only
 * and a long line cannot make the match slow.
 */
const MANAGER_FLAGS =
	/^(pnpm|npm|yarn|bun)\s+(?:(?:(?:--filter|-F|--dir|-C|--prefix|--cwd|--workspace)\s+[^-\s]\S*|-\S+)\s+)+/;
const SCRIPT =
	/^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:build|typecheck|type-check|check-types|tsc)(?=$|[\s:])/;
const TOOL =
	/^(?:tsc|vue-tsc|vite\s+build|next\s+build|webpack|turbo\s+(?:run\s+)?\S+|cargo\s+(?:build|test|clippy|check)|bazel\s+(?:build|test)|go\s+(?:build|test|vet)\s+\S*\.\.\.|docker\s+build|mvn|gradle|\.\/gradlew|make)(?=$|\s)/;
const TESTS =
	/^(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?test(?=$|[\s:])|vitest(?=$|\s)|jest(?=$|\s)|pytest(?=$|\s)|deno\s+test(?=$|\s))/;
/** Runs until stopped: it would keep a slot for good. */
const ENDLESS = /\s(?:--watch(?!=false)|-w|serve|dev)(?=$|\s)/;
/** Names a file or folder, so it is a targeted run (0.4 GiB). */
const TARGETED = /\s(?!-)\S*(?:\/|\.(?:test|spec)\b|\.py\b)/;

/** Whether a command holds a whole build, type-check or full test run. */
export function isHeavyJob(command: string) {
	return command.split(/&&|\|\||[;|\n(){}]/).some((part) => {
		const run = part
			.replace(LEAD, "")
			.replace(MANAGER_FLAGS, "$1 ")
			.replace(LEAD, "")
			.trim();
		if (ENDLESS.test(run)) return false;
		return (
			SCRIPT.test(run) ||
			TOOL.test(run) ||
			(TESTS.test(run) && !TARGETED.test(run))
		);
	});
}
