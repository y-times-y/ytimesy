import { useSyncExternalStore } from "react";

/**
 * Whether the person has seen an agent finish something here. Questions that
 * are not about their work (the privacy choice) wait for it. The workspace
 * says so (workspace-home.tsx); prompts outside it listen.
 */
let seen = false;
const listeners = new Set<() => void>();

export function noteFirstAnswer() {
	if (seen) return;
	seen = true;
	for (const listener of listeners) listener();
}

export function useFirstAnswerSeen() {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => seen,
		() => false,
	);
}
