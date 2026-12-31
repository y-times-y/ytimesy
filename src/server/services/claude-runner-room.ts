import type { CommandOutput } from "./workspace-machines";

/**
 * Whether a runner box has memory for one more Claude process. A box is small
 * and holds every process of its chats (about 200 MB each once it works), and
 * running out would end runs that already work. A run that finds no room looks
 * again for a moment, then its executor keeps the turn in line
 * (ClaudeRunnerBusy), asleep between looks.
 */

/** What one Claude process grows to, and what the box keeps for itself. */
export const CLAUDE_RUN_MIB = 300;
export const CLAUDE_BOX_RESERVE_MIB = 150;
/** How long a run waits for room, within its step. */
export const CLAUDE_ROOM_WAIT_MS = 15_000;
const LOOK_EVERY_MS = 3_000;

/** Free memory, then one line per Claude process with what it holds now (KiB). */
export const CLAUDE_ROOM_COMMAND =
	"awk '/^MemAvailable:/{print \"available\",$2}' /proc/meminfo; ps -eo rss=,comm= | awk '$2 ~ /^claude/{print \"run\",$1}'";

/**
 * Room for one more: free memory, less what processes that just started have
 * still to grow (a burst looks before any of them has). Null when unreadable,
 * which never holds a run back.
 */
export function claudeRunnerHasRoom(output: string): boolean | null {
	const available = /^available (\d+)$/m.exec(output)?.[1];
	if (!available) return null;
	const growing = [...output.matchAll(/^run (\d+)$/gm)].reduce(
		(total, [, rss]) =>
			total + Math.max(0, CLAUDE_RUN_MIB - Number(rss) / 1024),
		0,
	);
	return (
		Number(available) / 1024 - growing >=
		CLAUDE_RUN_MIB + CLAUDE_BOX_RESERVE_MIB
	);
}

/** Resolves true once the box has room (or cannot say), false after the wait. */
export async function waitForClaudeRunnerRoom(input: {
	readonly shell: (
		command: string,
		timeoutMs: number,
	) => Promise<Pick<CommandOutput, "exitCode" | "stdout">>;
	readonly signal: AbortSignal;
	readonly deadline: number;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly now?: () => number;
}): Promise<boolean> {
	const now = input.now ?? Date.now;
	const sleep =
		input.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
	const until = Math.min(now() + CLAUDE_ROOM_WAIT_MS, input.deadline);
	while (!input.signal.aborted) {
		const looked = await input
			.shell(CLAUDE_ROOM_COMMAND, 10_000)
			.catch(() => null);
		if (claudeRunnerHasRoom(looked?.stdout ?? "") !== false) return true;
		if (now() + LOOK_EVERY_MS >= until) return false;
		await sleep(LOOK_EVERY_MS);
	}
	// Stopped: the step itself ends the run.
	return true;
}
