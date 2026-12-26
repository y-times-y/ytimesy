import type { BrowserWindow } from "electron";

/**
 * Whether anyone can see a window: false while it is minimized, hidden or, on
 * macOS, on another desktop (Electron sends hide and show for it). The same
 * events come for a window macOS counts as fully covered, which is not a given:
 * a cover that is see-through or lets a corner show does not count. The page
 * cannot know: background throttling is off (main.ts), so its visibility stays
 * "visible". Tells on every change and to each page that loads; without word
 * from the system a window counts as seen.
 */
export function watchWindowSeen(
	window: BrowserWindow,
	startSeen: boolean,
	tell: (seen: boolean) => void,
) {
	let hidden = !startSeen;
	let minimized = false;
	let last = startSeen;
	const seen = () => !hidden && !minimized;
	const update = () => {
		if (seen() === last) return;
		last = seen();
		tell(last);
	};
	window.on("hide", () => {
		hidden = true;
		update();
	});
	window.on("minimize", () => {
		minimized = true;
		update();
	});
	const back = () => {
		hidden = false;
		minimized = window.isMinimized();
		update();
	};
	window.on("show", back);
	window.on("restore", back);
	window.on("focus", back);
	window.webContents.on("dom-ready", () => tell(last));
	return seen;
}
