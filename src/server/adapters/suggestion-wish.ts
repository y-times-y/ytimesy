/**
 * Whether the turn being queued should suggest the next message: the web
 * request's own page says so (a cookie set with the setting), and a message
 * that waited behind a turn keeps that turn's answer. Anything else (an
 * agent's wake, another client) asks for none.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<boolean>();

export function withSuggestionWish<T>(wanted: boolean, run: () => T): T {
	return scope.run(wanted, run);
}

export function suggestionWanted() {
	return scope.getStore() === true;
}
