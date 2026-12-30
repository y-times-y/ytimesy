/** A system that shows nothing by now has notifications turned off for the app. */
export const NOTICE_SHOWN_WITHIN_MS = 3_000;

/**
 * Shows a desktop notification, or does nothing when the browser cannot.
 *
 * `new Notification()` throws on some browsers even when permission is
 * granted (Chrome on Android only allows it through a service worker, and some
 * embedded browsers throw "Illegal constructor"). The callers run it inside a
 * React effect, so an uncaught throw reached the error boundary: a
 * "Something went wrong / Try again" page over a chat whose message had been
 * sent. A notification is only a nicety, so a failure here is swallowed.
 */
export function showNotification(
	title: string,
	options: NotificationOptions,
	onClick: () => void,
	/**
	 * The system refused to show it (turned off in its settings). macOS tells
	 * the desktop app's page nothing then, so no "show" in time counts too.
	 */
	onRefused?: () => void,
) {
	if (typeof Notification === "undefined") return;
	if (Notification.permission !== "granted") return;
	try {
		const notification = new Notification(title, options);
		if (onRefused) {
			const late = setTimeout(onRefused, NOTICE_SHOWN_WITHIN_MS);
			notification.onshow = () => clearTimeout(late);
			notification.onerror = () => {
				clearTimeout(late);
				onRefused();
			};
		}
		notification.onclick = () => {
			window.focus();
			// The desktop app: its window may be hidden in the tray.
			window.ytimesyDesktop?.focusWindow?.();
			onClick();
			notification.close();
		};
	} catch {
		// Not supported here; the tab-title dot still shows.
	}
}

/** Whether this page may notify; "unsupported" where it never can. */
export function notificationPermission():
	| NotificationPermission
	| "unsupported" {
	return typeof Notification === "undefined"
		? "unsupported"
		: Notification.permission;
}

/** Asks, from a click, and answers what the person chose; never throws. */
export async function askNotificationPermission() {
	try {
		if (notificationPermission() === "default")
			await Notification.requestPermission();
	} catch {
		// Refused outside a gesture: the answer below says so.
	}
	return notificationPermission();
}

/** Asks once whether notifications may be shown; never throws. */
export function requestNotificationPermission() {
	try {
		if (typeof Notification === "undefined") return;
		if (Notification.permission !== "default") return;
		void Promise.resolve(Notification.requestPermission()).catch(
			() => undefined,
		);
	} catch {
		// Some browsers refuse the request outside a user gesture.
	}
}
