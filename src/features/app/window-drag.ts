/**
 * macOS desktop: drag the window by the empty part of the top bar without any
 * `-webkit-app-region` (a drag region swallows clicks on the controls near it
 * at the native layer). The page reports a primary-button press on EMPTY bar
 * space to the app, which moves the window until the button is released.
 */

/** The bars that carry the window: the chat's title row and the right panel's tab strip. */
const BAR_CLASSES = ["session-title-row", "inspector-toolbar"];
const CONTROL_TAGS = new Set([
	"BUTTON",
	"A",
	"INPUT",
	"TEXTAREA",
	"SELECT",
	"SUMMARY",
	"LABEL",
	"VIDEO",
	"AUDIO",
]);
const CONTROL_ROLES = new Set([
	"button",
	"link",
	"tab",
	"menuitem",
	"menuitemcheckbox",
	"menuitemradio",
	"checkbox",
	"radio",
	"switch",
	"combobox",
	"textbox",
	"slider",
	"option",
	"menu",
	"listbox",
]);

/** The few parts of an element the filter reads (a DOM element fits). */
export interface BarNode {
	readonly tagName: string;
	readonly parentElement: BarNode | null;
	readonly classList: { contains(name: string): boolean };
	getAttribute(name: string): string | null;
}

function isControl(node: BarNode) {
	if (CONTROL_TAGS.has(node.tagName.toUpperCase())) return true;
	const role = node.getAttribute("role");
	if (role && CONTROL_ROLES.has(role)) return true;
	const editable = node.getAttribute("contenteditable");
	if (editable !== null && editable !== "false") return true;
	return node.getAttribute("data-no-window-drag") !== null;
}

/**
 * True when a press on `target` lands on empty bar space: inside one of the
 * bars and neither on nor inside a control (a button, link, field, tab, menu
 * item, editable text, or anything marked data-no-window-drag).
 */
export function isEmptyBarTarget(target: BarNode | null) {
	let inBar = false;
	for (let node = target; node; node = node.parentElement) {
		if (isControl(node)) return false;
		if (BAR_CLASSES.some((name) => node.classList.contains(name))) inBar = true;
	}
	return inBar;
}

export interface DragBridge {
	startWindowDrag?(): void;
	endWindowDrag?(): void;
	zoomWindow?(): void;
}

const END_EVENTS = ["pointerup", "pointercancel", "lostpointercapture"];

/** Starts listening; returns the stop function. Does nothing outside the macOS app. */
export function installWindowDrag(
	doc: Document,
	bridge: DragBridge | undefined,
) {
	const root = doc.documentElement;
	if (
		!bridge?.startWindowDrag ||
		root.getAttribute("data-desktop-platform") !== "darwin"
	)
		return () => undefined;
	const view = doc.defaultView;
	let endSession: (() => void) | null = null;

	const onDown = (event: PointerEvent) => {
		if (event.button !== 0 || event.defaultPrevented || endSession) return;
		if (!isEmptyBarTarget(event.target as BarNode | null)) return;
		// A transient element holds the pointer, so the release arrives even
		// outside the window.
		const holder = doc.createElement("div");
		holder.setAttribute("aria-hidden", "true");
		holder.style.cssText =
			"position:fixed;left:0;top:0;width:0;height:0;pointer-events:none";
		doc.body.appendChild(holder);
		const end = () => {
			if (!endSession) return;
			endSession = null;
			for (const type of END_EVENTS) {
				holder.removeEventListener(type, end);
				view?.removeEventListener(type, end);
			}
			view?.removeEventListener("blur", end);
			holder.remove();
			bridge.endWindowDrag?.();
		};
		try {
			holder.setPointerCapture(event.pointerId);
		} catch {
			// The window's own listeners below still end the drag.
		}
		for (const type of END_EVENTS) {
			holder.addEventListener(type, end);
			view?.addEventListener(type, end);
		}
		view?.addEventListener("blur", end);
		endSession = end;
		bridge.startWindowDrag?.();
	};
	const onDouble = (event: MouseEvent) => {
		if (event.button !== 0 || event.defaultPrevented) return;
		if (isEmptyBarTarget(event.target as BarNode | null)) bridge.zoomWindow?.();
	};
	doc.addEventListener("pointerdown", onDown);
	doc.addEventListener("dblclick", onDouble);
	return () => {
		doc.removeEventListener("pointerdown", onDown);
		doc.removeEventListener("dblclick", onDouble);
		endSession?.();
	};
}
