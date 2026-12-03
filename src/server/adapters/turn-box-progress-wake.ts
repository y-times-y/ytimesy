import type { ApiTurn } from "./api-turns";

/**
 * Open tabs of a chat learn that a box turn made progress. A box turn's progress is written to
 * Postgres only, so until its end the page showed one early chunk and then nothing (a 400-number
 * answer: 30 numbers at 10.5 s, all 400 at 25.8 s, 2026-12-02). This tells the chat's object, which
 * wakes its viewers (nothing when nobody watches), at most once per interval, and never fails or
 * delays the progress write that caused it. One instance per box socket, so the interval is per turn.
 */
export function progressWake(
	note: ((turn: ApiTurn) => Promise<unknown>) | undefined,
	options: {
		readonly intervalMs?: number;
		readonly maxWaitMs?: number;
		readonly now?: () => number;
	} = {},
) {
	const intervalMs = options.intervalMs ?? 1000;
	const maxWaitMs = options.maxWaitMs ?? 1500;
	const now = options.now ?? Date.now;
	let last = Number.NEGATIVE_INFINITY;
	return async (turn: ApiTurn): Promise<void> => {
		if (!note) return;
		const at = now();
		if (at - last < intervalMs) return;
		last = at;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				note(turn).catch(() => {}),
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, maxWaitMs);
				}),
			]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	};
}
