import { useSyncExternalStore } from "react";

/**
 * Whether customization is on, read from the page: the root marks
 * `<html data-customization="on">` from the server's flag
 * (customization-flag.tsx). Code outside React (the terminal, the code
 * highlighter, the customizations host) and CSS read the same mark, so all
 * of them follow one switch.
 */
export function customizationOnPage(): boolean {
	return (
		typeof document !== "undefined" &&
		document.documentElement?.dataset?.customization === "on"
	);
}

function subscribe(listener: () => void) {
	if (typeof MutationObserver === "undefined") return () => {};
	const observer = new MutationObserver(listener);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-customization"],
	});
	return () => observer.disconnect();
}

export function useCustomizationOnPage(): boolean {
	return useSyncExternalStore(subscribe, customizationOnPage, () => false);
}
