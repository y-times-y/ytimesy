/**
 * Whether anyone can see the app's window. The desktop app says so on the root
 * (`data-window-seen="no"`, packages/desktop/src/window-seen.ts), because the
 * page's own visibility stays "visible" there. No attribute (a browser, an
 * older app) counts as seen.
 */
export const windowSeen = (doc: Document = document) =>
	doc.documentElement.dataset.windowSeen !== "no";

/** Calls back on each change; returns the way to stop. */
export function onWindowSeen(
	listener: (seen: boolean) => void,
	doc: Document = document,
) {
	let last = windowSeen(doc);
	const observer = new MutationObserver(() => {
		const now = windowSeen(doc);
		if (now === last) return;
		last = now;
		listener(now);
	});
	observer.observe(doc.documentElement, {
		attributeFilter: ["data-window-seen"],
	});
	return () => observer.disconnect();
}
