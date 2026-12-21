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

/**
 * Cloud chats (a Durable Object, a box, this server) suggest nothing unless
 * the server setting YTIMESY_SUGGESTIONS_CLOUD=1 is on (default off, until the
 * cloud paths have had a live check). A chat on a computer (the desktop app,
 * Claude Code there) always follows the person's own switch.
 */
export function cloudSuggestionsOn(
	env: Readonly<Record<string, string | undefined>> = process.env,
) {
	const value = env.YTIMESY_SUGGESTIONS_CLOUD?.trim().toLowerCase();
	return value === "1" || value === "on" || value === "true";
}
