/**
 * The safe-mode keyboard shortcut, with no Node imports: the main process
 * (before-input-event) and the sandboxed preload both read it.
 */
/** The safe-mode shortcut: Option-Shift-Command-S on a Mac, Ctrl+Alt+Shift+S elsewhere. */
export const SAFE_MODE_ACCELERATOR = "CommandOrControl+Alt+Shift+S";

/** Whether a key press (Electron's before-input-event input) is the safe-mode shortcut. */
export function isSafeModeShortcut(
	input: {
		readonly type: string;
		readonly code?: string;
		readonly key?: string;
		readonly control?: boolean;
		readonly meta?: boolean;
		readonly alt?: boolean;
		readonly shift?: boolean;
		readonly isAutoRepeat?: boolean;
	},
	platform: string,
) {
	if (input.type !== "keyDown" || input.isAutoRepeat) return false;
	const command = platform === "darwin" ? input.meta : input.control;
	const isS = input.code === "KeyS" || input.key?.toLowerCase() === "s";
	return Boolean(command && input.alt && input.shift && isS);
}
