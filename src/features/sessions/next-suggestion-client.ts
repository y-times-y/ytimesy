/**
 * The page's side of next message suggestions (src/domain/next-suggestion.ts):
 * the setting (a cookie, so the server knows whether a send wants one; on
 * unless turned off) and the suggestions a chat on this computer delivered.
 */
import { useSyncExternalStore } from "react";
import {
	type LocalNextSuggestion,
	NEXT_SUGGESTION_COOKIE,
} from "#/domain/next-suggestion";

const listeners = new Set<() => void>();
const local = new Map<string, LocalNextSuggestion>();

function changed() {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function suggestionsOn() {
	return (
		typeof document !== "undefined" &&
		!new RegExp(`(?:^|;\\s*)${NEXT_SUGGESTION_COOKIE}=0(?:;|$)`).test(
			document.cookie,
		)
	);
}

/**
 * Before the first paint: tells the server this page shows suggestions, and
 * with them turned off marks <html> so none shows while the page hydrates.
 * Runs as an inline script, so it uses nothing from the module.
 */
export function suggestionBoot(name: string) {
	try {
		const off = new RegExp(`(?:^|;\\s*)${name}=0(?:;|$)`).test(document.cookie);
		if (off) document.documentElement.dataset.suggestions = "off";
		else document.cookie = `${name}=1; path=/; max-age=31536000; samesite=lax`;
	} catch {
		// No cookies: nothing is asked for.
	}
}

export const SUGGESTION_BOOT_SCRIPT = `(${suggestionBoot.toString()})(${JSON.stringify(NEXT_SUGGESTION_COOKIE)})`;

export function setSuggestionsOn(on: boolean) {
	document.cookie = `${NEXT_SUGGESTION_COOKIE}=${on ? 1 : 0}; path=/; max-age=31536000; samesite=lax`;
	if (on) delete document.documentElement.dataset.suggestions;
	else document.documentElement.dataset.suggestions = "off";
	changed();
}

/** Undefined on the server and while hydrating. */
export function useSuggestionsOn(): boolean | undefined {
	return useSyncExternalStore(subscribe, suggestionsOn, () => undefined);
}

export function noteLocalSuggestion(suggestion: LocalNextSuggestion) {
	local.set(suggestion.chatId, suggestion);
	changed();
}

export function useLocalSuggestion(chatId: string | null | undefined) {
	return useSyncExternalStore(
		subscribe,
		() => (chatId ? (local.get(chatId) ?? null) : null),
		() => null,
	);
}
