/**
 * Background work of the Node origin. On Workers a request's follow-up work
 * (startAfterResponse) keeps the request alive through `waitUntil`; on Node the
 * same promise is tracked here: errors are swallowed (as startAfterResponse
 * does), a task running past `maxAgeMs` is logged once (the Worker would have
 * cut it off), and shutdown waits for what is left, up to a bound.
 */
export type TaskRunner = {
	track(work: Promise<unknown>): void;
	readonly size: number;
	/** Resolves when every tracked task settled, or after `timeoutMs`; returns how many were left. */
	drain(timeoutMs: number): Promise<number>;
};

export function createTaskRunner(
	options: {
		maxAgeMs?: number;
		warn?: (message: string, detail: Record<string, unknown>) => void;
	} = {},
): TaskRunner {
	const maxAgeMs = options.maxAgeMs ?? 15 * 60_000;
	const warn = options.warn ?? ((...args) => console.warn(...args));
	const pending = new Set<Promise<unknown>>();
	return {
		track(work) {
			const tracked = work.then(
				() => undefined,
				() => undefined,
			);
			pending.add(tracked);
			const watchdog = setTimeout(
				() => warn("Background task is still running.", { maxAgeMs }),
				maxAgeMs,
			);
			watchdog.unref();
			void tracked.then(() => {
				clearTimeout(watchdog);
				pending.delete(tracked);
			});
		},
		get size() {
			return pending.size;
		},
		async drain(timeoutMs) {
			let timer: NodeJS.Timeout | undefined;
			const deadline = new Promise<false>((resolve) => {
				timer = setTimeout(() => resolve(false), timeoutMs);
			});
			try {
				// Tasks may start more tasks while draining.
				while (pending.size) {
					const settled = await Promise.race([
						Promise.allSettled([...pending]).then(() => true as const),
						deadline,
					]);
					if (!settled) break;
					await Promise.resolve();
				}
				return pending.size;
			} finally {
				clearTimeout(timer);
			}
		},
	};
}
