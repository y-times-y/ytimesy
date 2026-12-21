/**
 * The page's view of a chat on this computer follows the runner's live
 * progress. A runner that restarted after a crash never sends the end of the
 * turn it was running, so the open chat kept showing "Working" until a reload,
 * though the computer's store had already marked the turn interrupted. Every
 * change of the computer's status (a restarted runner reports one) is a reason
 * to read such a chat again.
 */
/** After a status change: the gaps before each read, while the chat still shows working (the end of the turn is written a moment after the runner reports). */
const READS_AT_MS = [400, 1500, 4000, 9000, 20_000];

export function rereadOnComputerStatus(
	local:
		| { onStatus?: (listener: (state: unknown) => void) => () => void }
		| undefined,
	shownWorking: () => boolean,
	reread: () => void,
): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reading = false;
	const next = (step: number) => {
		timer = setTimeout(() => {
			timer = undefined;
			if (!shownWorking()) {
				reading = false;
				return;
			}
			reread();
			if (step + 1 < READS_AT_MS.length) next(step + 1);
			else reading = false;
		}, READS_AT_MS[step]);
	};
	const off = local?.onStatus?.(() => {
		if (!shownWorking() || reading) return;
		reading = true;
		next(0);
	});
	return () => {
		off?.();
		if (timer) clearTimeout(timer);
		timer = undefined;
		reading = false;
	};
}
