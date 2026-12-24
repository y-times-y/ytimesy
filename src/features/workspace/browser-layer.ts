/**
 * Where the built-in browser's page may be drawn. The page is a native view
 * the desktop app lays over the window, above everything ytimesy draws, so it
 * is shown only while the panel's own area really is the topmost thing there.
 * Anything over the area hides it (Settings, a menu, a dialog, a toast, a
 * page a mod draws): nothing has to announce itself. In doubt it stays
 * hidden; the area shows through until it is clear again.
 */

/** Points are this far from the area's edge: its rounded corners and the panel's resize edge are not cover. */
const INSET = 8;
/** At most this far apart, so a small menu cannot sit between two points; a large area gets MOST per side. */
const STEP = 24;
const MOST = 16;
/** How long the area must have been clear before a covered page comes back. */
export const CLEAR_MS = 120;
const TICK_MS = 150;

export type LayerBounds = {
	x: number;
	y: number;
	width: number;
	height: number;
};

function spread(from: number, length: number) {
	const room = length - 2 * INSET;
	const count = Math.min(MOST, Math.max(2, Math.ceil(room / STEP) + 1));
	return Array.from(
		{ length: count },
		(_, index) => from + INSET + (room * index) / (count - 1),
	);
}

/** True while every point of the area is on screen and belongs to it. */
export function areaIsOnTop(element: Element) {
	const doc = element.ownerDocument;
	const rect = element.getBoundingClientRect();
	if (rect.width < 4 * INSET || rect.height < 4 * INSET) return false;
	for (const y of spread(rect.top, rect.height))
		for (const x of spread(rect.left, rect.width)) {
			// Null outside the window: a panel that slides out is not on screen.
			const hit = doc.elementFromPoint(x, y);
			if (!hit || !element.contains(hit)) return false;
		}
	return true;
}

/**
 * Keeps the native page over `element` while it is on top, until the returned
 * function is called; that, and the page going away, always hides it.
 */
export function layPageOver(
	element: Element,
	page: { show(bounds: LayerBounds): void; hide(): void },
) {
	const win = element.ownerDocument.defaultView as Window & typeof globalThis;
	let shown = "";
	// The first look needs no wait: nothing was over the area a moment ago.
	let clearSince = Number.NEGATIVE_INFINITY;
	let frame = 0;
	const check = () => {
		if (!areaIsOnTop(element)) {
			clearSince = Number.POSITIVE_INFINITY;
			if (shown) page.hide();
			shown = "";
			return;
		}
		const now = win.performance.now();
		if (clearSince > now) clearSince = now;
		if (now - clearSince < CLEAR_MS) return;
		const { left, top, width, height } = element.getBoundingClientRect();
		const key = `${left}|${top}|${width}|${height}`;
		if (key === shown) return;
		shown = key;
		page.show({ x: left, y: top, width, height });
	};
	const soon = () => {
		if (frame) return;
		frame = win.requestAnimationFrame(() => {
			frame = 0;
			check();
		});
	};
	page.hide();
	check();
	const mutations = new win.MutationObserver(soon);
	mutations.observe(element.ownerDocument.documentElement, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["class", "style", "hidden", "open", "data-state"],
	});
	const sizes = new win.ResizeObserver(check);
	sizes.observe(element);
	win.addEventListener("resize", check);
	// A move or a cover that changes nothing in the DOM (an animation) does not notify.
	const timer = win.setInterval(check, TICK_MS);
	const stop = () => {
		mutations.disconnect();
		sizes.disconnect();
		win.removeEventListener("resize", check);
		win.removeEventListener("pagehide", stop);
		win.clearInterval(timer);
		if (frame) win.cancelAnimationFrame(frame);
		page.hide();
	};
	// A reload, or a full load onto a newer build, runs no cleanup of React's.
	win.addEventListener("pagehide", stop);
	return stop;
}

const SHOWN_KEY = "ytimesy:browser-shown";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Notes the chat whose page this window shows, for a page load that comes without a cleanup. */
export function noteShownPage(store: Store, chatId: string | null) {
	try {
		if (chatId) store.setItem(SHOWN_KEY, chatId);
		else store.removeItem(SHOWN_KEY);
	} catch {
		// No storage: the note is only a second net.
	}
}

/** At a page's start: hides the browser page an earlier load of this window left on top. */
export function hideLeftoverPage(
	store: Store,
	bridge: { hide(chatId: string): void } | undefined,
) {
	if (!bridge) return;
	try {
		const chatId = store.getItem(SHOWN_KEY);
		if (chatId) bridge.hide(chatId);
		store.removeItem(SHOWN_KEY);
	} catch {
		// No storage: nothing was noted.
	}
}
