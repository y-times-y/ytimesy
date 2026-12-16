/**
 * Whether customization is on, read from the page: the root marks
 * `<html data-customization="on">` from the server's flag
 * (customization-flag.tsx). Code outside React (the terminal, frames, the
 * settled-markdown adopter, the customizations host) and CSS read this mark;
 * React code reads useCustomizationOn(). Both follow the one server flag.
 */
export function customizationOnPage(): boolean {
	return (
		typeof document !== "undefined" &&
		document.documentElement?.dataset?.customization === "on"
	);
}
