/**
 * Starts independent reads of a turn's setup together, so the setup costs the
 * slowest read instead of their sum. Every read starts at once, in the order
 * given; each result is a promise the caller awaits where it needs the value,
 * and a failure surfaces there (an unawaited failure is never unhandled, the
 * turn may end before it asks).
 */
export function startSetupReads<
	Reads extends Record<string, () => Promise<unknown>>,
>(reads: Reads): { [Key in keyof Reads]: ReturnType<Reads[Key]> } {
	const started: Record<string, Promise<unknown>> = {};
	for (const [name, read] of Object.entries(reads)) {
		const promise = read();
		promise.catch(() => {});
		started[name] = promise;
	}
	return started as { [Key in keyof Reads]: ReturnType<Reads[Key]> };
}
