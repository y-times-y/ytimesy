/** The Network Information API's event source, where the browser has one (Chrome). */
type NetworkInformation = Pick<
	EventTarget,
	"addEventListener" | "removeEventListener"
>;

/**
 * The browser's returns to the page: shown again, restored from the
 * back-forward cache, back online, or on another network (Wi-Fi to mobile
 * data). `awayMs` is how long the page was hidden; Infinity when what was
 * connected before is probably dead.
 */
export function browserReturns(wake: (awayMs: number) => void) {
	if (typeof document === "undefined") return () => {};
	let hiddenAt: number | null = null;
	const onVisibility = () => {
		if (document.visibilityState === "hidden") {
			hiddenAt = Date.now();
			return;
		}
		const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
		hiddenAt = null;
		wake(away);
	};
	const onPageShow = (event: PageTransitionEvent) => {
		if (event.persisted) wake(Number.POSITIVE_INFINITY);
	};
	const onNetwork = () => wake(Number.POSITIVE_INFINITY);
	const network = (navigator as { connection?: NetworkInformation }).connection;
	document.addEventListener("visibilitychange", onVisibility);
	window.addEventListener("pageshow", onPageShow);
	window.addEventListener("online", onNetwork);
	network?.addEventListener?.("change", onNetwork);
	return () => {
		document.removeEventListener("visibilitychange", onVisibility);
		window.removeEventListener("pageshow", onPageShow);
		window.removeEventListener("online", onNetwork);
		network?.removeEventListener?.("change", onNetwork);
	};
}
