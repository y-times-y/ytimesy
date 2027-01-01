/**
 * Which app a visitor can install, as `data-visitor` on the page's root before
 * anything is drawn: `mac`, `android`, `ios`, or `other` (Windows, Linux).
 * Every button is in the HTML and landing-page.css shows the fitting one, so
 * server and browser render the same and nothing snaps. Without the attribute
 * (no scripts) the page is a Mac's.
 */
export function visitorSystem(agent: string, touchPoints: number) {
	if (/Android/.test(agent)) return "android";
	// An iPad calls itself a Mac; no Mac has a touch screen.
	if (/iPhone|iPad|iPod/.test(agent)) return "ios";
	if (/Macintosh/.test(agent)) return touchPoints > 1 ? "ios" : "mac";
	return "other";
}

export const VISITOR_BOOT_SCRIPT = `try{var a=navigator.userAgent;document.documentElement.dataset.visitor=/Android/.test(a)?"android":/iPhone|iPad|iPod/.test(a)?"ios":/Macintosh/.test(a)?(navigator.maxTouchPoints>1?"ios":"mac"):"other"}catch(e){}`;
