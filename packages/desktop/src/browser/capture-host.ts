/**
 * Hidden windows that hold a built-in browser page another device watches
 * while no window of the app shows it (controller.ts `capture`). They are
 * never the app's windows: a deep link, the Dock or a menu never picks one.
 */
const hosts = new WeakSet<object>();

export function markCaptureHost(window: object) {
	hosts.add(window);
}

export function isCaptureHost(window: object) {
	return hosts.has(window);
}

/** The app's own windows among `windows` (capture hosts left out). */
export function appWindows<Window extends object>(windows: readonly Window[]) {
	return windows.filter((window) => !hosts.has(window));
}
