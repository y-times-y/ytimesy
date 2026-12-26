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
	let root: Element | null = null;
	const watch = () => {
		if (root === doc.documentElement) return;
		root = doc.documentElement;
		if (root) observer.observe(root, { attributeFilter: ["data-window-seen"] });
	};
	const observer = new MutationObserver(() => {
		// A page that draws itself anew replaces its root.
		watch();
		if (!root) return;
		const now = windowSeen(doc);
		if (now === last) return;
		last = now;
		listener(now);
	});
	observer.observe(doc, { childList: true });
	watch();
	return () => observer.disconnect();
}
