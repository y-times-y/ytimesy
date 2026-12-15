import { useSyncExternalStore } from "react";
import type { PartChoices } from "#/domain/mod-parts";

/**
 * Which mod draws each replaceable part (mod-parts.ts), as the person picked
 * in Settings, Mods. Read from the account on the web and in the desktop app
 * alike (the customizations host fills it), so a pick follows the person.
 */
let choices: PartChoices = {};
const listeners = new Set<() => void>();

export const partChoices = {
	get: () => choices,
	set(next: PartChoices) {
		choices = next;
		for (const listener of listeners) listener();
	},
	subscribe(listener: () => void) {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	},
};

const NONE: PartChoices = {};
export function usePartChoices(): PartChoices {
	return useSyncExternalStore(
		partChoices.subscribe,
		partChoices.get,
		() => NONE,
	);
}
