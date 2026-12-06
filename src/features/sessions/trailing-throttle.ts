/**
 * Runs `run` at once, then at most once per `windowMs`; a call made inside the
 * window runs when it ends (once, however many came). `cancel` drops that run.
 */
export function trailingThrottle(run: () => void, windowMs: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let waiting = false;
	const open = () => {
		timer = setTimeout(() => {
			timer = undefined;
			if (waiting) {
				waiting = false;
				run();
				open();
			}
		}, windowMs);
	};
	const throttled = () => {
		if (timer) {
			waiting = true;
			return;
		}
		run();
		open();
	};
	throttled.cancel = () => {
		clearTimeout(timer);
		timer = undefined;
		waiting = false;
	};
	return throttled;
}
