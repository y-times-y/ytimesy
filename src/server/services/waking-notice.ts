/** A machine still not running after this long is worth telling the person about. */
export const WAKING_NOTICE_AFTER_MS = 1_500;
/** One that runs but cannot be used yet (a slow disk, a slow first command). */
export const SLOW_READY_NOTICE_AFTER_MS = 5_000;

export interface WakingNotice {
	begin(): Promise<void>;
	end(): Promise<void>;
}

/**
 * Tells the person when a chat's own machine takes more than a moment to be
 * usable. `watch` starts the clock (only a chat that already has a machine is
 * watched), `running` says that it runs, and `settle` ends the notice, however
 * the wait went. A fast machine writes nothing, and a failing write never
 * changes the wait's outcome.
 */
export function wakingNoticeWatch() {
	let begun: Promise<void> | undefined;
	let notice: WakingNotice | undefined;
	let settled = false;
	let runs = false;
	const timers: ReturnType<typeof setTimeout>[] = [];
	const say = () => {
		if (!settled && notice) begun ??= notice.begin().catch(() => {});
	};
	return {
		watch(told: WakingNotice) {
			if (notice || settled) return;
			notice = told;
			timers.push(
				setTimeout(() => {
					if (!runs) say();
				}, WAKING_NOTICE_AFTER_MS),
				setTimeout(say, SLOW_READY_NOTICE_AFTER_MS),
			);
		},
		running() {
			runs = true;
		},
		async settle() {
			settled = true;
			for (const timer of timers) clearTimeout(timer);
			if (!begun) return;
			await begun;
			await notice?.end().catch(() => {});
		},
	};
}
