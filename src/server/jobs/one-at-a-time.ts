/**
 * Runs a job one at a time. Asked while it runs, it runs once more after,
 * however many asked: what they told of may have come too late for that run.
 * A run that has not ended after `giveUpMs` (a request that never answers)
 * stops holding the next one back; it is not cut off, so the job must be safe
 * to overlap.
 */
export function oneAtATime(job: () => Promise<void>, giveUpMs: number) {
	let running = false;
	let again = false;
	const run = async () => {
		running = true;
		do {
			again = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				job().catch(() => undefined),
				new Promise((resolve) => {
					timer = setTimeout(resolve, giveUpMs);
					timer.unref?.();
				}),
			]);
			clearTimeout(timer);
		} while (again);
		running = false;
	};
	return () => {
		if (running) again = true;
		else void run();
	};
}
