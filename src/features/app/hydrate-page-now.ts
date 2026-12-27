import type { Root } from "react-dom/client";

/** React's own call for "hydrate the boundaries around this element next" (not in its types). */
type SchedulesHydration = {
	unstable_scheduleHydration?: (target: Element) => void;
};

/**
 * Hydrates the page itself at the ordinary priority. The router puts the page
 * in a Suspense boundary, and React hydrates a boundary from the server "when
 * idle": the updates of the page's first effects then get that same lowest
 * priority. While anything keeps the page drawing (a reply streaming in, a
 * slow computer), they wait, and every redraw replays them: the open chat
 * becomes a new object each time, the effects that follow it answer with more
 * updates, and the window never rests again.
 */
export function hydratePageNow(root: Root, page: Document = document) {
	const target = page.querySelector("main") ?? page.body.firstElementChild;
	if (target)
		(root as Root & SchedulesHydration).unstable_scheduleHydration?.(target);
}
