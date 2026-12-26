/**
 * How the tray or menu bar icon is put up and kept (main.ts, tray.ts).
 *
 * macOS 26 can lock the main thread for good inside its own code for a menu
 * bar icon, mostly in the moments after the icon is made: every change to it
 * waits for a system queue that then never answers. Nothing in the app can end
 * that wait, so the icon is made once the start's own work is over, one change
 * at a time, and is touched afterwards only when it shows something else.
 */
import type { MenuItemConstructorOptions } from "electron";

/** macOS: how long after the start the icon is made, and the pause between its steps. */
export const ICON_WAIT_MS = 2000;
export const ICON_STEP_MS = 1000;

export function showIcon(input: {
	readonly platform: NodeJS.Platform;
	/** Makes the icon, `empty` when its picture comes in a later step. */
	readonly create: (empty: boolean) => void;
	readonly picture: () => void;
	readonly menu: () => void;
	/** The app is quitting: no step after that. */
	readonly stopped: () => boolean;
	/** No icon on this desktop. */
	readonly failed: () => void;
}) {
	const made = (empty: boolean) => {
		try {
			input.create(empty);
			return true;
		} catch {
			input.failed();
			return false;
		}
	};
	// Windows and Linux keep the app in the tray when its window closes: at once.
	if (input.platform !== "darwin") {
		if (made(false)) input.menu();
		return;
	}
	const later = (ms: number, step: () => void) =>
		setTimeout(() => {
			if (!input.stopped()) step();
		}, ms);
	later(ICON_WAIT_MS, () => {
		if (!made(true)) return;
		later(ICON_STEP_MS, () => {
			input.picture();
			later(ICON_STEP_MS, input.menu);
		});
	});
}

/**
 * Hands a menu on only when it shows something else than the last one (its
 * clicks always act on the app as it is then). `again` hands the next one on
 * anyway: a click ticked an item whose change then failed.
 */
export function whenChanged(set: (menu: MenuItemConstructorOptions[]) => void) {
	let shown: string | undefined;
	return {
		show: (menu: MenuItemConstructorOptions[]) => {
			const now = JSON.stringify(menu);
			if (now === shown) return;
			set(menu);
			shown = now;
		},
		again: () => {
			shown = undefined;
		},
	};
}
