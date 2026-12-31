/** A chat this long without activity has a machine whose disk reads slowly at first. */
const LONG_ASLEEP_MS = 30 * 60_000;

/** How long a chat stays open before its machine is woken: not one only clicked past. */
export const WAKE_ON_OPEN_AFTER_MS = 800;

/** Whether a chat's machine was asleep long enough that its first message would wait for it. */
export function machineLongAsleep(
	updatedAt: string | Date | null | undefined,
	now: number,
) {
	const at = updatedAt ? new Date(updatedAt).getTime() : Number.NaN;
	return Number.isFinite(at) && now - at >= LONG_ASLEEP_MS;
}

/**
 * Whether opening this chat wakes its machine. A machine used today answers
 * in a second, so typing is soon enough for it; one asleep for long took 26
 * to 84 s (2026-12-28), more than anyone types.
 */
export function wakesOnOpen(input: {
	readonly updatedAt: string | Date | null | undefined;
	readonly now: number;
	readonly running: boolean;
	/** The chat or its project lives on a computer: it has no cloud machine. */
	readonly onComputer: boolean;
	/** The Super agent has no machine. */
	readonly superAgent: boolean;
}) {
	return (
		!input.running &&
		!input.onComputer &&
		!input.superAgent &&
		machineLongAsleep(input.updatedAt, input.now)
	);
}
