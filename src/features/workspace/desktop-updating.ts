import {
	type AppUpdateView,
	type Updating,
	updatingAfter,
} from "#/domain/desktop-update";

/**
 * Whether the desktop app is restarting into an update, for the full-window
 * "Updating…" (desktop-update-notice.tsx). Outside React because two places
 * start it: the note and Settings. Works with every released app: one that
 * never says "installing" (before 0.2.0-beta.11) still gets the screen.
 */

/** An app that has not quit by then is not going to: the page comes back. */
export const UPDATING_GIVE_UP_MS = 75_000;
/** The screen is drawn before the app is asked to quit (it closes the window at once). */
const PAINT_MS = 50;

let updating: Updating = null;
let giveUp: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: Updating) {
	if (next?.confirmed === updating?.confirmed) return;
	updating = next;
	clearTimeout(giveUp);
	if (next) giveUp = setTimeout(() => set(null), UPDATING_GIVE_UP_MS);
	for (const listener of listeners) listener();
}

export const desktopUpdating = () => updating;

export function onDesktopUpdating(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** The app's updater said something. */
export function noteDesktopUpdate(update: AppUpdateView | null) {
	set(updatingAfter(updating, update));
}

/** "Restart to update": the screen first, then the restart. */
export function startDesktopUpdate(bridge: { install(): void }) {
	if (updating) return;
	set({ confirmed: false });
	setTimeout(() => bridge.install(), PAINT_MS);
}
