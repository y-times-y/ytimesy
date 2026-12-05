import { type ComponentType, useEffect, useState } from "react";

/**
 * The kill switch for the web sign-in rain: set false and nothing is
 * imported, nothing renders. (For a person who prefers less motion,
 * prefers-reduced-motion already makes it a still picture.)
 */
export const BINARY_RAIN_ON_WEB = true;

/**
 * Slow 1/0 columns behind the web sign-in card. The first render is nothing,
 * so the server markup and the first client render are the same; after
 * hydration the drawing loads as its own small chunk (the entry bundle does
 * not grow) and fades in over 1.2 s. The trade: the rain is not in the
 * server HTML, so it appears a moment after the page, never at first paint.
 * Leaving the page unmounts it, so it never runs behind a chat.
 */
export function BinaryRain() {
	const [View, setView] = useState<ComponentType | null>(null);
	useEffect(() => {
		if (!BINARY_RAIN_ON_WEB) return;
		let live = true;
		void import("./binary-rain-view").then((m) => {
			if (live) setView(() => m.BinaryRainView);
		});
		return () => {
			live = false;
		};
	}, []);
	return View ? <View /> : null;
}
