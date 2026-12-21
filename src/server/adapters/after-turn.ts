/**
 * Work that follows a settled turn without holding it, or the next one, back.
 * A chat's object gives it a database scope and a waitUntil of its own; a
 * long-lived process (a box, a computer, the local worker) just runs it.
 */
import { AsyncLocalStorage } from "node:async_hooks";

type Defer = (work: () => Promise<unknown>) => void;
const scope = new AsyncLocalStorage<Defer>();

export function withAfterTurn<T>(defer: Defer, run: () => Promise<T>) {
	return scope.run(defer, run);
}

export function runAfterTurn(work: () => Promise<unknown>) {
	const settled = () =>
		work().catch((error: unknown) => {
			console.warn("After-turn work failed.", {
				message: error instanceof Error ? error.message.slice(0, 200) : "?",
			});
		});
	const defer = scope.getStore();
	if (defer) defer(settled);
	else void settled();
}
