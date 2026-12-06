import { useSyncExternalStore } from "react";
import type { PreparedImportView } from "#/domain/agent-sessions-view";

/**
 * A session chosen outside the composer (Settings > Coding sessions) waits
 * here for the new-chat composer, which takes it and shows it as its
 * "Continuing" chip. In memory only: it is a handle to a session the app keeps.
 */
let pending: PreparedImportView | null = null;
const listeners = new Set<() => void>();

export function setPendingSession(prepared: PreparedImportView | null) {
	pending = prepared;
	for (const listener of listeners) listener();
}

/** The composer takes the session once. */
export function takePendingSession(): PreparedImportView | null {
	const taken = pending;
	if (taken) setPendingSession(null);
	return taken;
}

export function usePendingSession(): PreparedImportView | null {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		() => pending,
		() => null,
	);
}
